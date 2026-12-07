// コンソールを HTTP サーバーのページ（手元の serveWeb）と固定のデータで開き、画面を撮って横スクロールを確かめる。
// 場面の多くは、コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中の代用品の den が答える（fake-den.mjs）。HTTP サーバーの場面（WEB_SCENES ほか）は、手元のサーバーの /api を呼ぶ。
// 撮る仕事（場面 × 大きさ。job で数える）を、いくつかのブラウザで同時に撮る。同時に撮る数は --jobs <数>（-j <数>）で、既定は CPU の数。
// 引数に場面の名前（撮る画像の名前の先頭。前方一致で、カンマ区切りか空白区切りで複数）を渡すと、その場面だけを撮る（例: normal,web-fold、repos、store）。
// --list は、撮らずに場面の名前の一覧を出して終える。
// --mocks は、書き出しの場面（mock-）だけを撮り、docs/spec/mocks/ に静的な HTML のモックアップと一覧のページを書き出して、撮った画像と比べる（shots-mock.mjs）。
// 書き出しの場面は、--mocks か、名前で mock を選んだときだけ撮る（引数なしでは撮らない）。
// 確かめの結果は、撮り終えた仕事から並べた順に出す（同時に撮っても、1 つずつ撮ったときと同じ順）。
import { AsyncLocalStorage } from "node:async_hooks";
import { chown, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { format } from "node:util";
import { chromium } from "playwright";
import { AWAITING_NEEDS, LARGE_SCREEN, awaitingJumpScenes, awaitingScenes, baseScenes, explainScenes, feedWideScenes, findingsScenes, guideScenes, imageBodies, inboxScenes, kindsScenes, mockScenes, partsScenes, questionsScenes, recommendScenes, scenes, subagentScenes, touchFirst, wideScenes, workingScenes } from "./scenes.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { pressedName } from "./press.mjs";
import { NAP_ALL_WIDTHS, REPO_WIDTHS, napAllShots, repoShots } from "./shots-repos.mjs";
import { STORE_WIDTHS, storeShots } from "./shots-store.mjs";
import { FILTER_WIDTHS, filterShots } from "./shots-filter.mjs";
import { MEETING_WIDTHS, meetingShots } from "./shots-meeting.mjs";
import { REPORT_WIDTHS, reportShots } from "./shots-report.mjs";
import { SUPPORT_RUNS, supportShots } from "./shots-support.mjs";
import { NOTIFY_WIDTHS, notifyShots } from "./shots-notify.mjs";
import { HALTS, haltShots } from "./shots-halt.mjs";
import { guideHome, guideShot } from "./shots-guide.mjs";
import { MOCK_DIR, checkMockIndex, mockShot, writeMockIndex } from "./shots-mock.mjs";
import { HOME_CLOSED_SIZES, HOME_MERGE_SIZES, HOME_OPEN_SIZES, HOME_SIZES, HOME_SUBAGENT_SIZES, HOME_SWIPE_SIZES, HOME_VARIANTS, homeBase, homeClosed, homeKinds, homeLong, homeMerge, homeOpen, homeOutside, homePending, homePulls, homeQuestions, homeShots, homeSubagent, homeSwipe, homeVariant } from "./shots-home.mjs";
import { sceneAnswer, serveWeb, talkSeq } from "./web-page.mjs";
import { MODEL_CHOICES, profileModelName } from "../../panel/models.js";

const OUT = resolve(".shots");
const ARGS = parseArgs(process.argv.slice(2));
const STARTED = Date.now();
// 場面の多くを撮る幅。どちらも 1 列（下のタブ）で、700px は幅の広いスマホやタブレットの縦向き
const WIDTHS = [360, 700];
// ペインを並べる（ログと詳細の 2 列）幅。panel.css の --two-w。これより狭い幅はユーザのアイコンをドロワーの一番下の段に置く
const WIDE_W = 800;
const TAG_ORDER = ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"];
const BUNDLE = resolve("dist/panel.js");
await assertFresh(BUNDLE, resolve("panel"));
const ASSETS = { css: await readFile(resolve("panel/panel.css"), "utf8"), js: await readFile(BUNDLE, "utf8") };
// 代用品のエンドポイントで開くコンソールのページ。どの人格の id でも配る。/api には答えるが、代用品のエンドポイントは呼ばない
const SITE = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scenes[0].payloads) });
/** 場面の人格のコンソールのページ。 */
const pageOf = (scene) => `${SITE.origin}/p/${encodeURIComponent(scene.scope)}`;

/**
 * 引数を読む。--jobs <数>・--jobs=<数>・-j <数> は同時に撮る数（既定は CPU の数）。--list は撮らずに場面の名前を出して終える。
 * ほかは場面の名前（カンマ区切りで複数）。
 * 読めない引数があれば止める。
 */
function parseArgs(args) {
  let jobs = availableParallelism();
  let list = false;
  let mocks = false;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const m = /^(?:--jobs|-j)(?:=(.*))?$/.exec(arg);
    if (arg === "--list") list = true;
    else if (arg === "--mocks") mocks = true;
    else if (m) {
      const value = m[1] ?? args[++i];
      jobs = Number(value);
      if (!Number.isInteger(jobs) || jobs < 1) {
        console.error(`同時に撮る数が読めない: ${value}（1 以上の整数）`);
        process.exit(2);
      }
    } else if (arg.startsWith("-")) {
      console.error(`知らない引数: ${arg}（--jobs <数>、--list、--mocks と、場面の名前を受ける）`);
      process.exit(2);
    } else names.push(...arg.split(",").map((s) => s.trim()).filter(Boolean));
  }
  // --mocks は書き出しの場面（mock-）だけを撮り、docs/spec/mocks/ に HTML を書き出す。場面の名前を渡せば、そのうちの合うものだけ
  if (mocks && !names.length) names.push("mock-");
  return { jobs, list, mocks, names };
}

/** まとめた JS（just shots が先に just panel で作る）がなければ、または panel/ の JS より古ければ止める。 */
async function assertFresh(bundle, dir) {
  const built = await stat(bundle).catch(() => null);
  const sources = (await readdir(dir, { recursive: true })).filter((n) => n.endsWith(".js"));
  const stale = [];
  for (const name of sources) if (!built || (await stat(resolve(dir, name))).mtimeMs > built.mtimeMs) stale.push(name);
  if (!built || stale.length) {
    console.error(built ? `dist/panel.js が panel/ の ${stale.join(", ")} より古い。just panel でまとめ直してください` : "dist/panel.js がない。just panel でまとめてください");
    process.exit(1);
  }
}

/** ブラウザの中で動く代用品の den。コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中で答える（fake-den.mjs の __installDen）。 */
function stub({ scope, payloads, storage, client, folds }) {
  // まとめた JS（dist/panel.js）はバージョンを入れないので、場面のバージョンをコンソールのバージョンにする
  if (client) window.DEN_BUILD = client;
  for (const [k, v] of Object.entries(storage ?? {})) localStorage.setItem(k, JSON.stringify(v));
  const repo = scope.split("--")[0];
  // イシューのタブのたためる見出しは、場面が初めの形（folds: "default"）を撮るのでなければ全部開いておく。
  // コンソールが覚えた値は消さない（読み直しても形が残るかを見る）
  const foldKey = `den-work-folds:${repo}`;
  if (folds !== "default" && localStorage.getItem(foldKey) === null) localStorage.setItem(foldKey, JSON.stringify({ later: false, ext: false, loose: false }));
  const noWork = { repo, repo_full: `example/${repo}`, issues_at: null, pulls_at: null, issues: [], pulls: [] };
  // den の側のマージ権。set_merge で変わり、一覧と詳細はそのときの値を返す。変わるたびにリビジョン rev を増やす
  let rev = 100;
  // den の側の受け入れた issue と、list_work のリビジョン。accept_issue で変わる
  const accepted = new Set();
  let workRev = payloads.work?.work_rev ?? 1;
  const merges = new Map(payloads.personas.map((p) => [p.id, { mode: "none", issues: [], ...p.merge, rev }]));
  const withMerge = (p) => p && { ...structuredClone(p), merge: structuredClone(merges.get(p.id)) };
  // 場面の会話（scenes.mjs の message の形）を、人格 id の並びに混ぜるメッセージの記録（全体の talk）にする（web-page.mjs の withTalks と同じ）。
  // seq は、行が指す talk の記録か空いた seq ならそれ（その talk を置き換える）、ほかの記録が使っていれば 100000 に会話の番号を足したもの
  const talkSeq = (m, events) => {
    const seq = m.sent_seq ?? m.received_seq ?? null;
    if (seq === null) return 100_000 + m.id;
    const used = events.find((e) => e.seq === seq);
    return !used || used.kind === "talk" ? seq : 100_000 + m.id;
  };
  const withTalks = (id, events) => {
    const talks = (payloads.messages ?? []).filter((m) => m.from_persona === id || m.to_persona === id).map((m) => {
      const sent = m.from_persona === id;
      const flag = window.__flags?.get(talkSeq(m, events));
      const flagged = flag === undefined ? m.flagged_at : flag;
      return {
        seq: talkSeq(m, events), at: m.at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den",
        ...(m.from_persona ? { from_persona: m.from_persona } : {}), ...(m.to_persona ? { to_persona: m.to_persona } : {}),
        ...(m.peer_name ? (sent ? { to_name: m.peer_name } : { from_name: m.peer_name }) : {}),
        body: m.body ?? events.find((e) => e.seq === m.sent_seq || e.seq === m.received_seq)?.body ?? m.digest ?? "",
        ...(m.digest ? { digest: m.digest } : {}), ...(flagged ? { flagged_at: flagged } : {}), flaggable: m.flaggable !== false,
      };
    });
    const seqs = new Set(talks.map((e) => e.seq));
    const all = [...events.filter((e) => !seqs.has(e.seq)), ...talks];
    // payloads.eventsSorted なら、den と同じく新しい順（seq の大きい順）に並べる（コンソールは並びの最後を手元の一番古い記録とみて、答え済みの質問のカードを出す境にする）。
    // ほかの場面は会話を後ろに足したまま（要約のフラグの場面 stream-flag は、並べ替えるとフラグを付けた後に旗が消える。フラグの書き換えのリビジョンを送らないため）
    return payloads.eventsSorted ? all.sort((a, b) => b.seq - a.seq) : all;
  };
  const talkEvents = (id) => withTalks(id, payloads.personas.find((x) => x.id === id)?.events ?? []).filter((e) => e.scope === "den" && e.kind === "talk");
  const payloadOf = (tool, input) => {
    // den の記録の範囲は、場面の記録から決める（den は get_persona にいつも付ける）。会話は人格の記録の並びに混ぜる
    if (tool === "get_persona") {
      const own = withMerge(payloads.personas.find((x) => x.id === input.id));
      if (!own) return own;
      const p = { ...own, events: withTalks(own.id, own.events ?? []) };
      const seqs = (p.events ?? []).map((e) => e.seq);
      // 場面が範囲を決めていても、一番新しい側は混ぜた会話の seq まで広げる
      const range = p.events_range ? { ...p.events_range, newest: Math.max(p.events_range.newest ?? 0, ...seqs) } : { oldest: seqs.length ? Math.min(...seqs) : null, newest: seqs.length ? Math.max(...seqs) : null };
      // after・before・oldest_first・limit で絞る（詳細のタイムラインが押した記録の前後を読む）。何も付けなければ全部
      if (input.after === undefined && input.before === undefined && input.until_at === undefined && !input.oldest_first && !input.events_only) return { ...p, events_range: range };
      const matched = (p.events ?? [])
        .filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before) && (input.until_at === undefined || e.at <= input.until_at))
        // at_order なら at の新しい順（同じ at なら seq の大きい順）
        .sort((a, b) => (input.oldest_first ? a.seq - b.seq : input.at_order ? b.at - a.at || b.seq - a.seq : b.seq - a.seq));
      // limit は返す件数（既定 100）
      const limit = input.limit ?? 100;
      const page = { events: matched.slice(0, limit), events_more: matched.length > limit, events_range: range };
      // events_only なら、id と記録のフィールドだけ
      return input.events_only ? { id: p.id, ...page, versions: { events: range.newest ?? 0 } } : { ...p, ...page };
    }
    // 受け入れた issue（accept_issue）は「外から」と「要検討」を外し、リビジョン（work_rev）を付ける
    if (tool === "list_work") {
      if (!payloads.work || !accepted.size) return payloads.work ?? noWork;
      return { ...payloads.work, work_rev: workRev, issues: payloads.work.issues.map((i) => (accepted.has(i.number) ? { ...i, external: false, later: false } : i)) };
    }
    // issue の本文（get_issue）。本文は場面の bodies（番号 → GitHub が描いた HTML。コンソールは body_html を出す）。false なら GitHub で引けなかった。PR の番号やない番号は invalid
    if (tool === "get_issue") {
      const i = (payloads.work?.issues ?? []).find((x) => x.number === input.issue);
      if (!i) throw { code: "invalid", message: `#${input.issue} は issue ではありません` };
      const body = payloads.bodies?.[input.issue];
      if (body === false) throw { code: "github_failed", message: "GitHub で引けませんでした" };
      return { number: i.number, title: i.title, body: "", body_html: body ?? "", state: i.state ?? "open", labels: i.labels ?? [], author: i.author ?? "example-bot", created_at: i.updated_at, updated_at: i.updated_at, url: i.url };
    }
    // レビューの指摘（形は src/manager.ts の listFindings と同じ）。pr を付ければ、その PR の回だけ
    if (tool === "list_findings") {
      const rounds = (payloads.findings ?? {})[input.issue] ?? [];
      const rev = payloads.daemon.findings_rev?.[input.repo] ?? 0;
      return { repo: input.repo, repo_full: `example/${input.repo}`, issue: input.issue, rounds: rounds.filter((r) => input.pr === undefined || r.pr === input.pr), findings_rev: rev };
    }
    // 人格から利用者への質問（形は src/manager.ts の listQuestions と同じ）。repo の人格ごとに番号の順。repo を省けば全リポジトリ、waiting なら答えを待つものだけ
    if (tool === "list_questions") {
      const qs = (payloads.questions ?? []).filter((q) => !input.waiting || q.state === "waiting");
      const all = input.repo === undefined;
      const personas = payloads.personas.filter((p) => all || p.repo === input.repo).flatMap((p) => {
        const questions = qs.filter((q) => q.persona === p.id).sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
        return questions.length ? [{ id: p.id, repo: p.repo, questions: structuredClone(questions) }] : [];
      });
      const revs = payloads.daemon.questions_rev ?? {};
      return { personas, questions_rev: all ? { ...revs } : { [input.repo]: revs[input.repo] ?? 0 } };
    }
    return { ...payloads, daemon: { ...payloads.daemon, started_at: startedAt }, personas: payloads.personas.map(withMerge) };
  };
  // den を起動し直す。起動時刻が変わり、マージ権はすべて none に戻り、リビジョンは前より小さい値から始まる（時計が戻ったとき）
  let startedAt = 1_000;
  window.__denRestart = () => {
    startedAt += 1;
    rev = 50;
    for (const id of merges.keys()) merges.set(id, { mode: "none", issues: [], rev });
  };
  // コンソールが呼んだツール（{ tool, input }）と、den が送った通知（{ tool: "push:<通知>" }）、つないだ SSE（{ tool: "events" }）
  window.__calls = [];
  // den の変化の通知。hold のある場面では、人格の一覧と詳細を送らずに止めておき、__release で古い順に送る。
  // 送る内容は、止めたときの den の値。now を付けると、送るときの den の値（den が送るまでに値が変わった）。
  window.__held = [];
  window.__release = (n = window.__held.length, now = false) => {
    for (const held of window.__held.splice(0, n)) held(now);
  };
  const notify = () => {
    if (!payloads.hold) return setTimeout(() => window.__push({ force: true }), 0);
    const list = payloadOf("list_personas", {});
    const detail = { ...payloadOf("get_persona", { id: scope }), after: null };
    window.__held.push((now) => (now ? window.__push({ force: true }) : window.__sendRaw("personas", list)));
    window.__held.push((now) => (now ? window.__push({ force: true }) : window.__sendRaw("persona", detail)));
  };
  // 今の一覧を取っておき、後で送る（遅れて届いた、起動し直す前の den の一覧）
  let kept = null;
  window.__keepList = () => {
    kept = payloadOf("list_personas", {});
  };
  window.__sendKept = () => window.__sendRaw("personas", kept);
  // den が変わったことを知らせる（変わっていなくても、一覧と詳細を送り直す）
  window.__poll = () => notify();
  // 人格が今動いた（最終活動を今にする）。担当の並びは最終活動の新しい順なので、並びが変わる
  window.__touch = (id) => {
    payloads.personas.find((p) => p.id === id).last_active = Date.now();
  };
  // 人格に新しい記録が届いた（seq は手元の一番新しいものの次、時刻は今）。一覧のリビジョンを上げて知らせる
  window.__addEvent = (id, e) => {
    const p = payloads.personas.find((x) => x.id === id);
    const seq = Math.max(0, ...withTalks(id, p.events ?? []).map((x) => x.seq)) + 1;
    p.events = [{ seq, at: Date.now(), ...e }, ...(p.events ?? [])];
    rev += 1;
    notify();
  };
  // 人格の状態（online・offline など）が変わった。一覧のリビジョンを上げて知らせる
  window.__setState = (id, state) => {
    payloads.personas.find((p) => p.id === id).state = state;
    rev += 1;
    notify();
  };
  // 人格の返事待ち（awaiting_reply と needs）が変わった
  window.__setAwaiting = (id, on, needs = null) => {
    Object.assign(payloads.personas.find((p) => p.id === id), { awaiting_reply: on, needs: on ? needs : null });
    rev += 1;
  };
  // 人格が指摘の状態を替えた（set_finding）。リポジトリの指摘のリビジョンを上げ、人格の一覧のリビジョンも上げて知らせる
  window.__setFinding = (issue, label, state) => {
    for (const r of payloads.findings[issue]) for (const f of r.findings) if (f.label === label) f.state = state;
    const repo = scope.split("--")[0];
    payloads.daemon = { ...payloads.daemon, findings_rev: { ...payloads.daemon.findings_rev, [repo]: (payloads.daemon.findings_rev?.[repo] ?? 0) + 1 } };
    rev += 1;
    notify();
  };
  // 質問が替わった（人格が record_answer・withdraw_question を呼んだ、コンソールから答えた）。リポジトリの質問のリビジョンを上げ、人格の一覧のリビジョンも上げて知らせる
  // repo は質問した人格のリポジトリ（省くと表示中の人格のリポジトリ）
  const bumpQuestions = (repo = scope.split("--")[0]) => {
    payloads.daemon = { ...payloads.daemon, questions_rev: { ...payloads.daemon.questions_rev, [repo]: (payloads.daemon.questions_rev?.[repo] ?? 0) + 1 } };
    rev += 1;
    notify();
    return payloads.daemon.questions_rev[repo];
  };
  window.__setQuestion = (id, patch) => {
    Object.assign(payloads.questions.find((q) => q.id === id), patch, { updated_at: Date.now() });
    bumpQuestions();
  };
  window.__addQuestion = (q) => {
    payloads.questions.push(q);
    bumpQuestions();
  };
  window.__questionsRelease = () => {
    for (const resolve of (window.__questionsHeld ?? []).splice(0)) resolve();
  };
  // コンソールから答える（answer_question）。choice は 1 始まりの番号か選択肢の文。答え済み・取り下げは conflict（形は src/manager.ts の answerQuestion と同じ）
  function answerQuestion(input) {
    const q = payloads.questions.find((x) => x.id === input.id);
    if (!q) throw { code: "not_found", message: `${input.id} の質問はありません` };
    if (q.state !== "waiting") throw { code: "conflict", message: `${input.id} は${q.state === "answered" ? "答え済み" : "取り下げ済み"}です` };
    if (q.kind === "notice") throw { code: "invalid", message: `${input.id} は連絡なので、答えるものがありません` };
    const choice = typeof input.choice === "number" ? q.choices[input.choice - 1] : input.choice ?? null;
    Object.assign(q, { state: "answered", answer: { choice, text: input.text ?? null }, answered_at: Date.now(), updated_at: Date.now() });
    const repo = q.persona.split("--")[0];
    // window.__answerQuiet を立てている間は、リビジョンを上げずに返す（den の変化の通知が答えのレスポンスより遅れて届く）
    if (window.__answerQuiet) return { repo, question: structuredClone(q), questions_rev: (payloads.daemon.questions_rev?.[repo] ?? 0) + 1 };
    return { repo, question: structuredClone(q), questions_rev: bumpQuestions(repo) };
  }
  // コンソールから取り下げる（dismiss_question）。理由は「利用者が取り下げた」。答え済み・取り下げは conflict（形は src/manager.ts の dismissQuestion と同じ）
  function dismissQuestion(input) {
    const q = payloads.questions.find((x) => x.id === input.id);
    if (!q) throw { code: "not_found", message: `${input.id} の質問はありません` };
    if (q.state !== "waiting") throw { code: "conflict", message: `${input.id} は${q.state === "answered" ? "答え済み" : "取り下げ済み"}です` };
    Object.assign(q, { state: "withdrawn", reason: "利用者が取り下げた", updated_at: Date.now() });
    const repo = q.persona.split("--")[0];
    return { repo, question: structuredClone(q), questions_rev: bumpQuestions(repo) };
  }
  // 日記が届き、den が日記を待っていた担当を起こした（daemon.splits から外し、担当を一覧に足して知らせる。#678）
  window.__splitDone = (id) => {
    const wait = (payloads.daemon.splits ?? []).find((w) => w.id === id);
    const main = payloads.personas.find((x) => x.repo === wait.repo && !x.role);
    payloads.daemon = { ...payloads.daemon, splits: payloads.daemon.splits.filter((w) => w !== wait) };
    payloads.personas.push({ ...main, id, role: wait.name, group: wait.group, state: "starting", caffeinate: false, origin: { from: wait.from, at: Date.now() }, session_id: null, session_url: null, last_active: Date.now(), events: [] });
    rev += 1;
    merges.set(id, { mode: "none", issues: [], rev });
    notify();
  };
  // den が自分でマージ権を変えた（オフにして「なし」に戻したなど）
  window.__denMerge = (id, merge) => merges.set(id, { ...merge, rev: ++rev });
  function setMerge(input) {
    const p = payloads.personas.find((x) => x.id === input.id);
    if (input.mode === "all" && p.state === "offline") throw { code: "tool_error", message: "オフラインの人格には「すべて」を付けられません。先にオンにしてください" };
    // add_issue・remove_issue は、den の今の値に 1 件足す・外す（src/manager.ts の mergeStep と同じルール）
    let next = input;
    if (input.add_issue !== undefined || input.remove_issue !== undefined) {
      const now = merges.get(p.id);
      const have = now.mode === "issues" ? now.issues : [];
      const rest = have.filter((n) => n !== input.remove_issue);
      next = input.add_issue !== undefined ? { mode: "issues", issues: [...have, input.add_issue] }
        : now.mode !== "issues" || rest.length === have.length ? now
        : rest.length ? { mode: "issues", issues: rest } : { mode: "none", issues: [] };
    }
    const issues = next.mode === "issues" ? [...new Set(next.issues)].sort((a, b) => a - b) : [];
    const merge = { mode: next.mode, issues, rev: ++rev };
    merges.set(p.id, merge);
    return structuredClone(merge);
  }
  // 等幅の書体（--font-mono）の計算済みの値
  window.__mono = () => {
    const probe = document.createElement("span");
    probe.style.fontFamily = "var(--font-mono)";
    document.body.appendChild(probe);
    const f = getComputedStyle(probe).fontFamily;
    probe.remove();
    return f;
  };
  // 色の変数を、計算済みの色に直す
  window.__color = (v) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${v})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  };
  // コンソールは本物のインターフェース（panel/web-port.js）で、ページの中の代用品の den を呼ぶ（fake-den.mjs）。den は操作の後に変わった内容を送る
  const scopeEvents = () => (payloads.personas.find((x) => x.id === scope)?.events ?? []).map((e) => e.seq);
  window.__installDen({
    beat: 1000,
    log: (entry) => window.__calls.push(entry),
    read: (tool, input) => structuredClone(payloadOf(tool, input)),
    versions: () => ({
      started: startedAt, personas: rev, events: Math.max(0, ...scopeEvents(), ...talkEvents(scope).map((e) => e.seq)), event_edits: 0, work: workRev,
    }),
    async call(tool, input) {
      window.__calls.push({ tool, input });
      // 担当を増やすのを失敗させる（window.__splitFail を立てている間）
      if (tool === "split" && window.__splitFail) throw { code: "tool_error", message: "担当を増やせませんでした" };
      // 担当を増やすレスポンスを止める（window.__splitHold を立てている間。window.__splitRelease() で返す）
      if (tool === "split" && window.__splitHold) {
        await new Promise((resolve) => { window.__splitRelease = resolve; });
        notify();
        return { id: `${input.repo}--${input.name}` };
      }
      // 質問の読みを止める（window.__questionsHold を立てている間に呼んだもの）。返すのは呼んだときの den の値で、window.__questionsRelease() でまとめて返す
      if (tool === "list_questions" && window.__questionsHold) {
        const snap = structuredClone(payloadOf(tool, input));
        await new Promise((resolve) => { (window.__questionsHeld ??= []).push(resolve); });
        return snap;
      }
      // コンソールから質問に答える。window.__answerHold を立てている間はレスポンスを止める（window.__answerRelease() で返す）
      if (tool === "answer_question") {
        if (window.__answerHold) await new Promise((resolve) => { window.__answerRelease = resolve; });
        return answerQuestion(input);
      }
      // コンソールから質問を取り下げる。window.__dismissHold を立てている間はレスポンスを止める（window.__dismissRelease() で返す）
      if (tool === "dismiss_question") {
        if (window.__dismissHold) await new Promise((resolve) => { window.__dismissRelease = resolve; });
        return dismissQuestion(input);
      }
      // コンソールからコマンドの解説を頼む（形は src/manager.ts の explainCommand と同じ）。window.__explainFail を立てている間は断る
      if (tool === "explain_command") {
        if (window.__explainFail) throw { code: "tool_error", message: "解説を頼めません（試し）" };
        return { persona: { id: input.persona, name: "🦊 den" }, support: { id: "_support", name: "🛟 サポート" } };
      }
      // 指摘を読めない issue（window.__findingsFail に番号を入れている間）
      if (tool === "list_findings" && window.__findingsFail?.includes(input.issue)) throw { code: "server_unavailable", message: "den に届きません" };
      // 指摘の読みに答えない issue（window.__findingsHang に番号を入れている間に呼んだもの）
      if (tool === "list_findings" && window.__findingsHang?.includes(input.issue)) return new Promise(() => {});
      // 閉じた PR の読み足しに答えない場面（読み足している途中を撮る）
      if (tool === "list_work" && input.closed_limit !== undefined && payloads.closedHold) return new Promise(() => {});
      // コンソールのひと眠り（ask_nap）。den は連絡係で届けたときに記録を残す。ここではすぐ届けたことにして、記録を足して知らせる
      if (tool === "ask_nap") {
        const p = payloads.personas.find((x) => x.id === input.id);
        const seq = Math.max(0, ...(p.events ?? []).map((e) => e.seq)) + 1;
        p.events = [...(p.events ?? []), { seq, at: Date.now(), kind: "den", text: "おやすみなさいの声をかけた", tags: ["den"] }];
        rev += 1;
        notify();
        return { id: p.id, name: p.role ? `${p.display_name}/${p.role}` : p.display_name };
      }
      // コンソールのひと眠り（全員）（ask_nap_all）。セッションのあるオンラインと接続中の人格には今すぐ頼み、セッションのあるオフラインの人格には取っておく（nap_held）。形は src/manager.ts の askNapAll と同じ
      if (tool === "ask_nap_all") {
        const has = payloads.personas.filter((p) => p.session_id);
        const now = has.filter((p) => p.state === "online" || p.state === "starting").length;
        const later = has.filter((p) => p.state === "offline");
        for (const p of later) p.nap_held = true;
        rev += 1;
        notify();
        return { now, later: later.length };
      }
      // 人格のモデルを替える（set_model）。den の側の指定を書き換えて知らせる（次のひと眠りから効くので、状態は変えない）
      if (tool === "set_model") {
        const p = payloads.personas.find((x) => x.id === input.id);
        p.model = input.model;
        rev += 1;
        notify();
        return { ...structuredClone(p), merge: structuredClone(merges.get(p.id)) };
      }
      if (payloads.actDelay && ["turn_on", "turn_off", "retire", "split"].includes(tool)) {
        await new Promise((resolve) => setTimeout(resolve, payloads.actDelay));
        notify();
        return { id: input.id };
      }
      if (tool === "set_merge") {
        if (payloads.mergeDelay) await new Promise((resolve) => setTimeout(resolve, payloads.mergeDelay));
        const merge = setMerge(input);
        notify();
        return merge;
      }
      // accept_issue は受け入れて list_work のリビジョンを上げ、set_later と同じ形で返す
      if (tool === "accept_issue") {
        accepted.add(input.issue);
        workRev += 1;
        notify();
        return { repo: payloads.work?.repo ?? "den", repo_full: payloads.work?.repo_full ?? "example/den", issue: input.issue, later: false, work_rev: workRev };
      }
      // flag_digest はメッセージの記録（seq）のフラグを書き換え、フラグを返す（形は src/manager.ts の flagDigest と同じ。書き換えのリビジョンは送らない）
      if (tool === "flag_digest") {
        const flaggedAt = input.flagged ? Date.now() : null;
        (window.__flags ??= new Map()).set(input.message, flaggedAt);
        notify();
        return { message: input.message, flagged: input.flagged, flagged_at: flaggedAt, rev: 0 };
      }
      const payload = payloadOf(tool, input);
      if (["turn_on", "turn_off", "retire", "split"].includes(tool)) notify();
      return payload;
    },
  });
}

/**
 * ページに代用品の den を入れる。先に本物のインターフェースが呼ぶ入口（fakeTransport）を置き、代用品（stub）がそこに den を入れる。
 * before は入口を置いた後、代用品を入れる前に呼ぶ（入口を包む代用品を足す。shots-repos.mjs）。
 */
async function addStub(page, arg, before) {
  await page.addInitScript(fakeTransport);
  if (before) await before();
  await page.addInitScript(stub, arg);
}

/** 本物のインターフェースで開くコンソールには代用品（stub）を入れないので、色の変数を計算済みの色に直す関数（window.__color）だけを入れる。 */
function colorHelper() {
  window.__color = (v) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${v})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  };
}

async function overflow(page) {
  return page.evaluate(() => {
    const over = (el) => el.scrollWidth - el.clientWidth;
    const targets = ["statusbar", "drawer", "dlist"].map((id) => document.getElementById(id));
    return [document.documentElement, ...targets].filter(Boolean).filter((el) => over(el) > 0).map((el) => el.id || el.tagName);
  });
}

/**
 * 左のドロワーを出す。本文の見出しのバーの「☰」を押す（並べられない幅では本文の上に重ねて開き、並べられる幅では本文の横に出す）。
 * もう出していれば（バーに「☰」がない）何もしない。開いても「☰」からフォーカスを動かさないかを確かめ、違う点を返す。
 */
async function openDrawer(page) {
  if (!(await page.$("#drawerBtn"))) return [];
  await page.click("#drawerBtn");
  await page.waitForFunction(() => document.getElementById("drawer").classList.contains("open") || document.documentElement.classList.contains("den-dock"));
  const focused = await page.evaluate(() => document.activeElement?.id);
  return focused === "drawerBtn" || focused === "drawerMenu" ? [] : [`ドロワーを開くとフォーカスが動く: ${focused}`];
}

const STATE_LABEL = { online: "オンライン", error: "エラー", offline: "オフライン", starting: "起動中" };

/** フッターのタブ（ログ・詳細・イシュー）が、場面の期待と合っているか。フッターに「一覧」ボタンもユーザのアイコンも出さない（☰ は見出しのバー、設定はドロワー）。違う点を返す。 */
async function footerChecks(page, scene, width, selected) {
  const wrong = [];
  const f = await page.evaluate(() => {
    const colorOf = window.__color;
    const list = document.querySelector('#statusbar [role="tablist"]');
    const tabs = [...document.querySelectorAll('#statusbar [role="tab"]')];
    const on = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    const boxed = (el) => {
      const s = getComputedStyle(el);
      return s.backgroundColor === colorOf("--surface") && s.borderTopColor === colorOf("--line") && s.borderTopWidth === "1px" && s.boxShadow !== "none" && parseFloat(s.borderTopLeftRadius) >= 20;
    };
    return {
      old: !!document.querySelector(".sbctx, .sbstate, .sbitem, .sbbar"),
      tabs: tabs.map((t) => t.querySelector("span").textContent),
      icons: tabs.map((t) => t.querySelectorAll("svg").length),
      selected: on?.dataset.tab ?? null,
      selectedLook: on ? getComputedStyle(on).backgroundColor === colorOf("--accent-soft") && Number(getComputedStyle(on).fontWeight) >= 600 : false,
      otherLook: tabs.filter((t) => t !== on).every((t) => getComputedStyle(t).backgroundColor === "rgba(0, 0, 0, 0)"),
      count: document.querySelector('#tab-issues .tn')?.textContent ?? null,
      listBoxed: list ? boxed(list) : false,
      btnShown: !!document.querySelector("#statusbar [data-open-drawer]"),
      // 「☰」にエラーの数を付けない（#449。エラーはドロワーの見出しの「エラー n」で知らせる）
      err: !!document.querySelector("#drawerBtn .berr") || /エラー/.test(document.getElementById("drawerBtn")?.getAttribute("aria-label") ?? ""),
      // 見出しのバーの「☰」には、返事待ちの点を付けない（インボックスの数のバッジに替えた。#1070）
      wait: (() => {
        const btn = document.getElementById("drawerBtn");
        return btn ? { dot: !!btn.querySelector(".await-dot"), label: btn.getAttribute("aria-label") } : null;
      })(),
      acct: !!document.querySelector("#statusbar #acctbtn"),
    };
  });
  if (f.old) wrong.push("フッターに状態・最終活動・コンテキストの使用量が残っている");
  if (f.tabs.join() !== "ログ,イシュー") wrong.push(`タブが違う: ${f.tabs.join()}`);
  if (f.icons.some((n) => n !== 1)) wrong.push("タブにアイコンがない");
  if (f.selected !== selected) wrong.push(`選んだタブが違う: ${f.selected}`);
  if (!f.selectedLook || !f.otherLook) wrong.push("選んだタブが --accent-soft の地の太字でない");
  if (scene.count !== undefined && f.count !== scene.count) wrong.push(`イシューの数が違う: ${f.count}`);
  if (!f.listBoxed) wrong.push("タブの帯が丸い枠でない");
  if (f.btnShown) wrong.push("フッターに一覧ボタンが出ている");
  if (f.err) wrong.push("「☰」にエラーの数が残っている");
  // 「☰」がない（ドロワーを並べている）場面では確かめない
  if (f.wait && (f.wait.dot || f.wait.label.includes("返事待ち"))) wrong.push(`「☰」に返事待ちの点が残っている: ${JSON.stringify(f.wait)}`);
  if (f.acct) wrong.push("フッターにユーザのアイコンが出ている");
  // issue と PR は den が変化の通知で送る。コンソールは読み直さない
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_work" || c.tool === "push:work" || c.tool === "events"));
  const id = scene.scope;
  const opened = calls.filter((c) => c.tool === "events");
  if (calls.some((c) => c.tool === "list_work") || !calls.some((c) => c.tool === "push:work") || !opened.length || opened[0].input.id !== id) wrong.push(`issue と PR の届き方が違う: ${JSON.stringify(calls)}`);
  return wrong;
}

/** イシューのタブの行。 */
async function workState(page) {
  return page.evaluate(() => {
    const colorOf = window.__color;
    const rows = [...document.querySelectorAll(".worksec .wrow")];
    const kindOf = (r) => ["merged", "closed", "pr"].find((k) => r.classList.contains(k)) ?? "issue";
    return {
      feed: !!document.querySelector("#flow"),
      panel: document.getElementById("tabpanel")?.getAttribute("role"),
      rows: rows.map((r) => r.querySelector(".wn").textContent),
      nested: [...document.querySelectorAll(".worksec .wprs .wrow .wn")].map((n) => n.textContent),
      kinds: rows.map(kindOf),
      meta: Object.fromEntries(rows.map((r) => [r.querySelector(".wn").textContent, [...r.querySelector(".wm").children].map((c) => c.textContent).join(" ")])),
      // 行を押すとイシューの詳細に出し（ボタン）、右端の ↗ だけが GitHub を新しいタブで開くリンク
      links: rows.every((r) => { const a = r.querySelector(":scope > a.ext"); return r.querySelector(":scope > button.wopen[data-issue]") && a && a.target === "_blank" && a.rel === "noopener" && /^https:\/\/github\.com\//.test(a.href) && !!a.querySelector("svg") && !r.querySelector(":scope > .wopen a"); }),
      // アイコンの色。issue は --ok、PR は --accent、マージ済みは --merged、マージせずに閉じたものは --muted。作業中の行は、アイコンの代わりに順番の番号
      colors: rows.filter((r) => !r.querySelector(".wpos")).every((r) => getComputedStyle(r.querySelector(".wic")).color === colorOf({ issue: "--ok", pr: "--accent", merged: "--merged", closed: "--muted" }[kindOf(r)])),
      // 閉じた PR のタイトルと番号は --muted
      doneText: rows.filter((r) => ["merged", "closed"].includes(kindOf(r))).every((r) => getComputedStyle(r.querySelector(".wt")).color === colorOf("--muted") && getComputedStyle(r.querySelector(".wn")).color === colorOf("--muted")),
      closedChecks: document.querySelectorAll(".worksec li[data-k^='c'] .wsw, .worksec .wprs .wsw").length,
      mono: rows.filter((r) => r.querySelector(".wbr")).every((r) => getComputedStyle(r.querySelector(".wbr")).fontFamily === window.__mono()),
      none: document.querySelector(".worksec .none, .worksec .banner")?.textContent ?? null,
      // 行と区切り線は一覧の左右の余白の外まで、画面の左右の端まで。アイコンと ↗ は余白の内側（入れ子の PR はさらに 22px 内）
      edges: (() => {
        const pane = document.getElementById("wpane"), sec = document.querySelector(".worksec");
        if (!pane || !sec) return null;
        const pr = pane.getBoundingClientRect(), left = pr.left + pane.clientLeft, right = left + pane.clientWidth;
        const sr = sec.getBoundingClientRect();
        const near = (a, b) => Math.abs(a - b) < 1;
        const bad = [];
        for (const li of document.querySelectorAll(".worksec .work > li")) {
          const r = li.getBoundingClientRect();
          if (!near(r.left, left) || !near(r.right, right)) bad.push(`${li.dataset.k}: 行 ${Math.round(r.left - left)}/${Math.round(right - r.right)}`);
        }
        for (const r of rows) {
          const nested = !!r.closest(".wprs");
          const a = r.getBoundingClientRect(), ic = r.querySelector(".wic").getBoundingClientRect(), ext = (r.querySelector(":scope > a.ext svg") ?? r).getBoundingClientRect();
          if (!near(a.left, left) || !near(a.right, right)) bad.push(`${r.querySelector(".wn").textContent}: 行の幅 ${Math.round(a.left - left)}/${Math.round(right - a.right)}`);
          if (!near(ic.left, sr.left + (nested ? 22 : 0)) || !near(ext.right, sr.right)) bad.push(`${r.querySelector(".wn").textContent}: 中身 ${Math.round(ic.left - sr.left)}/${Math.round(sr.right - ext.right)}`);
        }
        return bad;
      })(),
    };
  });
}

/** イシューのタブが、場面の期待と合っているか。違う点を返す。 */
async function workChecks(page, scene) {
  const wrong = [];
  const w = await workState(page);
  if (w.feed) wrong.push("イシューのタブに最近の出来事が出ている");
  if (w.panel !== "tabpanel") wrong.push("本文に tabpanel がない");
  if (w.rows.join() !== scene.work.join()) wrong.push(`行の並びが違う: ${w.rows.join()}`);
  if (w.nested.join() !== (scene.nested ?? []).join()) wrong.push(`字下げした PR が違う: ${w.nested.join()}`);
  if (w.rows.length && !w.links) wrong.push("行全体が新しいタブで開く GitHub へのリンクでない");
  if (!w.colors) wrong.push("issue のアイコンが --ok、PR のアイコンが --accent、マージ済みの PR が --merged、閉じた PR が --muted でない");
  if (!w.doneText) wrong.push("閉じた PR の題と番号が --muted でない");
  if (w.closedChecks) wrong.push("PR の行か閉じた PR の行がずらせる");
  if (!w.mono) wrong.push("ブランチが等幅でない");
  if (w.edges?.length) wrong.push(`行か区切り線が画面の端まで届いていないか、中身の位置が違う: ${w.edges.join(", ")}`);
  for (const [n, text] of Object.entries(scene.meta ?? {})) if (w.meta[n] !== text) wrong.push(`${n} の下の行が違う: ${w.meta[n]}`);
  if (scene.none !== undefined && w.none !== scene.none) wrong.push(`何もないときの表示が違う: ${w.none}`);
  if (scene.none === undefined && w.none !== null) wrong.push(`余計な表示がある: ${w.none}`);
  // ログのタブと同じく、見出しのバーの下で一覧だけをスクロールさせる
  wrong.push(...(await paneChecks(page, "wpane")));
  if (await page.evaluate(() => !!document.getElementById("feedPick"))) wrong.push("イシューのタブの見出しの帯に絞り込みがある");
  // 見出しのバーの右端は「⚿ なし ⌄」のボタン
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const mode = scene.merge?.mode ?? me.merge?.mode ?? "none";
  const n = mode === "issues" ? (scene.merge?.issues ?? me.merge?.issues ?? []).length : 0;
  wrong.push(...(await pickChecks(page, "mergePick", `マージ権（${MERGE_LABEL[mode]}${n ? ` ${n} 件` : ""}）`, `${MERGE_LABEL[mode]}${n || ""}`)).map((w) => `マージ権のボタン: ${w}`));
  // 閉じた PR の先にまだあれば、一番上（初めの位置）は一番古い閉じた PR の行が一覧の上端（見出しのバーの下）に来る位置。
  // 「前を読み込んでいます」のマークはその上に隠れる（マークの下端が一覧の上端より上）
  const older = () => page.evaluate(() => {
    const el = document.getElementById("wpane");
    const mark = el.querySelector(".wolder");
    const tier = el.getBoundingClientRect().top;
    const first = el.querySelector(".worksec > .work > li");
    const m = mark && mark.getBoundingClientRect();
    return mark && { top: el.scrollTop, center: Math.round(m.top + m.height / 2 - tier), hidden: Math.round(m.bottom - tier), row: first && Math.round(first.getBoundingClientRect().top - tier), text: mark.textContent.trim(), spin: !!mark.querySelector(".zspin") };
  });
  const o = await older();
  const rest = o ? o.top : 0;
  if (scene.closed) {
    if (!o) wrong.push("閉じた PR の先があるのに「前を読み込んでいます」の印がない");
    else {
      if (o.text !== "前を読み込んでいます" || !o.spin) wrong.push(`印の形が違う: ${o.text}`);
      if (o.hidden > 0) wrong.push(`開いたときに、印が一覧の上に隠れていない: ${JSON.stringify(o)}`);
      if (o.row === null || Math.abs(o.row) > 1) wrong.push(`開いたときに、一番古い閉じた PR の行が見出しの帯のすぐ下にない: ${JSON.stringify(o)}`);
    }
  } else if (o) wrong.push("閉じた PR の先がないのに印がある");
  // 人が上へスクロールしたら閉じた PR を読み足す。読んでいる間は、上に出たマークが回る。撮った後は一番上に戻す
  if (scene.closed) {
    await page.$eval("#wpane", (el) => { el.scrollTop = 0; });
    await page.waitForTimeout(150);
    const asked = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_work" && c.input.closed_limit !== undefined).map((c) => c.input));
    if (!asked.length || asked[0].closed_limit !== 10 || asked[0].closed_before_number !== 86) wrong.push(`上へスクロールしても閉じた PR を読み足さない: ${JSON.stringify(asked)}`);
    const l = await older();
    if (!l || l.center < 0) wrong.push(`読み足している間に印が見えていない: ${JSON.stringify(l)}`);
    await shoot(page, scene, "loading");
    await page.$eval("#wpane", (el, rest) => { el.scrollTop = rest; }, rest);
    await page.waitForTimeout(80);
  }
  return wrong;
}

/**
 * フッターのグラデーションの濃さを、撮った画素で測る。境目（フッターの見えているバーの上端）で --bg の 60%、
 * 外（流れの側）へ 12px で 30%、24px で透明になり、その間はまっすぐ変わる。内へ 8px で 80%、16px で不透明になる。
 * フッターの下は --bg と大きく違う 1 色の板をフッターのすぐ下に重ね、バーの外（画面の左端から 4px）の画素で測る。画素の色から --bg の不透明さを求める。違う点を返す。
 */
async function fadeChecks(page, paneId) {
  const geo = await page.evaluate((paneId) => {
    const bg = window.__color("--bg").match(/[\d.]+/g).slice(0, 3).map(Number);
    const under = bg.map((c) => (c < 128 ? 255 : 0));
    // 見えているバーの上端（タブのバーと一覧ボタンのうち、出ているものの上端）
    const foot = Math.min(...[...document.querySelectorAll("#statusbar .sb > *")].map((n) => n.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top));
    const style = document.createElement("style");
    style.id = "fadeprobe";
    style.textContent = `#${paneId} { background: rgb(${under.join()}) !important; } #${paneId} > * { visibility: hidden !important; }
      #fadeboard { position: fixed; left: 0; right: 0; top: ${foot - 40}px; bottom: 0; z-index: 11; background: rgb(${under.join()}); }`;
    document.head.append(style);
    const board = document.createElement("div");
    board.id = "fadeboard";
    document.body.append(board);
    return { foot, bg, under };
  }, paneId);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const png = await page.screenshot({ animations: "disabled" });
  await page.evaluate(() => { document.getElementById("fadeprobe").remove(); document.getElementById("fadeboard").remove(); });
  // 境目から外への長さ d の所の画素（負なら内）。フッターは上へ測る
  const points = [
    ...[0.5, 12, 23].map((d) => ["フッター", d, geo.foot - d, 4]),
    ...[-8, -16].map((d) => ["フッター", d, geo.foot - d, 4]),
  ];
  const px = await page.evaluate(async ({ data, ps }) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const s = img.width / innerWidth;
    // 測る画素の中心の位置（css px）も返す
    return ps.map(([y, x]) => {
      const row = Math.floor(y * s);
      return { y: (row + 0.5) / s, rgb: [...ctx.getImageData(Math.floor(x * s), row, 1, 1).data].slice(0, 3) };
    });
  }, { data: png.toString("base64"), ps: points.map((p) => [p[2], p[3]]) });
  const k = [0, 1, 2].reduce((a, i) => (Math.abs(geo.bg[i] - geo.under[i]) > Math.abs(geo.bg[a] - geo.under[a]) ? i : a), 0);
  const wrong = [];
  points.forEach(([where], i) => {
    const { y, rgb } = px[i];
    const d = geo.foot - y;
    const want = Math.min(1, Math.max(0, (24 - d) / 40));
    const got = (rgb[k] - geo.under[k]) / (geo.bg[k] - geo.under[k]);
    if (Math.abs(got - want) > 0.05) wrong.push(`${where}のグラデーションの、境目から${d < 0 ? "内" : "外"}へ ${Math.abs(d).toFixed(2)}px の濃さが ${Math.round(want * 100)}% でない: ${Math.round(got * 100)}%`);
  });
  return wrong;
}

/**
 * 1 列の見出しのバーの右端の、1 つのボタン（「絞り込み すべて ⌄」か「⚿ なし ⌄」）。バーの右端（本文の列の右端から 8px 内）に、バーの縦の中心に揃えて置く。
 * id はボタンの id、label は読み上げ名、text は字。違う点を返す。
 */
async function pickChecks(page, id, label, text) {
  const e = await page.evaluate((id) => {
    const btn = document.getElementById(id);
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    const band = document.getElementById("bhead").getBoundingClientRect();
    const right = document.querySelector(".col").getBoundingClientRect().right;
    return {
      label: btn.getAttribute("aria-label"),
      expanded: btn.getAttribute("aria-expanded"),
      popup: btn.getAttribute("aria-haspopup"),
      text: btn.textContent.trim(),
      icons: btn.querySelectorAll("svg").length,
      height: r.height,
      mid: Math.abs(r.top + r.height / 2 - (band.top + (band.height - 1) / 2)) < 1,
      right: Math.round(right - r.right),
      inBand: !!btn.closest("#bhead .bright"),
    };
  }, id);
  if (!e) return [`見出しの帯に ${id} がない`];
  const wrong = [];
  if (e.label !== label || e.expanded !== "false" || e.popup !== "menu") wrong.push(`ボタンの読み上げか開閉が違う: ${e.label} ${e.expanded} ${e.popup}`);
  if (e.text !== text || e.icons !== 2) wrong.push(`ボタンの中がアイコンと「${text}」と ⌄ でない: ${e.text} ${e.icons}`);
  if (!e.inBand || e.right !== 8 || !e.mid || e.height !== 40) wrong.push(`ボタンが帯の右端に、高さ 40px で縦の中心を揃えて置かれていない: ${JSON.stringify(e)}`);
  return wrong;
}

/**
 * ドロワーの行の形。行（まとまりの見出しも）は一覧の左右の端まで届く全幅で、下に 1px の --line の線を引く。人格の行は高さ 52px で、字のボタンを置かない。
 * まとまりの見出しは行の名前と同じ 15px の --muted の字。表示中の行は --surface-2 の地と、左端の 3px の --accent の縦線。
 * グループのタグは、名前より先に縮めて「…」で切る（scene.tagCut なら、切れているタグがある）。違う点を返す。
 */
async function drawerLook(page, scene) {
  const d = await page.evaluate(() => {
    const list = document.getElementById("dlist");
    const lr = list.getBoundingClientRect();
    const line = (el) => getComputedStyle(el).borderBottomWidth === "1px" && getComputedStyle(el).borderBottomColor === window.__color("--line");
    const full = (el) => { const r = el.getBoundingClientRect(); return Math.abs(r.left - lr.left) < 1 && Math.abs(r.right - lr.left - list.clientWidth) < 1; };
    const items = [...list.querySelectorAll(".members > .dsw, .ghead")];
    const cur = list.querySelector(".dsw.cur");
    const bar = cur && getComputedStyle(cur, "::before");
    const heads = [...list.querySelectorAll(".ghead")];
    return {
      notFull: items.filter((el) => !full(el)).map((el) => el.dataset.swipe ?? el.textContent.trim()),
      noLine: items.filter((el) => !line(el)).map((el) => el.dataset.swipe ?? el.textContent.trim()),
      heights: [...new Set([...list.querySelectorAll(".dsw .row")].map((row) => row.getBoundingClientRect().height))],
      texts: [...list.querySelectorAll(".dsw .btn, .dsw .act")].length,
      heads: heads.every((h) => getComputedStyle(h).fontSize === "15px" && getComputedStyle(h).color === window.__color("--muted")),
      cur: cur ? { mark: cur.querySelector('.row[aria-current="true"]') !== null, bg: getComputedStyle(cur.querySelector(".wslide")).backgroundColor === window.__color("--surface-2"), bar: bar.content !== "none" && bar.width === "3px" && bar.backgroundColor === window.__color("--accent") && Math.abs(cur.getBoundingClientRect().left - lr.left) < 1 } : null,
      here: !!list.querySelector('.row[aria-current="true"]'),
      // 長いグループ名のタグは「…」で切る。名前より先に縮めるので、名前が切れる行ではタグも切れている
      tags: [...list.querySelectorAll(".dsw .gtag")].map((g) => {
        const id = g.closest(".row").querySelector(".id");
        const cut = g.scrollWidth > g.clientWidth;
        return { cut, ok: (!cut || getComputedStyle(g).textOverflow === "ellipsis") && (id.scrollWidth <= id.clientWidth || cut) };
      }),
    };
  });
  const wrong = [];
  if (d.tags.some((t) => !t.ok)) wrong.push("長いグループ名のタグが、名前より先に「…」で切れていない");
  if (scene?.tagCut && !d.tags.some((t) => t.cut)) wrong.push("長いグループ名のタグが切れていない");
  if (d.notFull.length) wrong.push(`全幅でない行: ${d.notFull.join(", ")}`);
  if (d.noLine.length) wrong.push(`下に --line の線がない行: ${d.noLine.join(", ")}`);
  if (d.heights.join() !== "52") wrong.push(`行の高さが 52px でない: ${d.heights.join(", ")}`);
  if (d.texts) wrong.push(`人格の行に字のボタンがある: ${d.texts}`);
  if (!d.heads) wrong.push("まとまりの見出しが 15px の --muted の字でない");
  if (d.here && !d.cur) wrong.push("表示中の行に印（.cur）がない");
  if (d.cur && (!d.cur.mark || !d.cur.bg || !d.cur.bar)) wrong.push(`表示中の行が --surface-2 の地と左端の 3px の --accent の線でない: ${JSON.stringify(d.cur)}`);
  return wrong;
}

/** ドロワーの人格の行を上から順に「id ボタンの読み上げ名」で返す。 */
async function drawerRows(page) {
  return page.$$eval("#dlist .dsw", (rows) =>
    rows.map((row) => {
      const button = row.querySelector(":scope > button[data-act]");
      return button ? `${button.dataset.id} ${button.getAttribute("aria-label")}` : "(ボタンなし)";
    }),
  );
}

/** ドロワーで、名前のあるグループのバッジが付く行の id。 */
async function taggedRows(page) {
  return page.$$eval("#dlist .row", (rows) => rows.filter((row) => row.querySelector(".gtag")).map((row) => row.dataset.go ?? "?"));
}

/**
 * ドロワーの行をずらして出す電源のボタン。scene.power の行を 1 つずつマウスで左へずらして開き、ボタンの形と色を確かめる。
 * ボタンは行の右に幅 64px・行の高さいっぱいで、内容は電源の記号だけ。読み上げ名とツールは、オンライン「オフにする」（turn_off）、オフライン・エラー「オンにする」（turn_on）。
 * オンライン: 記号は明るい緑（明るい画面 #1ecb63、暗い画面 #5cf59a）。明るい画面は地を、暗い画面は記号のにじみを 2.2 秒の周期で揺らす。動きを減らす設定では揺らさない。
 * オフライン: --off-soft の地に --muted。エラー: --crit-soft の地に --crit。どちらも揺らさない。
 * 全部をずらした形を撮る（-power）。揺らぎは一番強い所で止めて撮る。違う点を返す。
 */
async function powerChecks(page, scene) {
  const wrong = [];
  const dark = scene.colorScheme === "dark";
  const WANT = {
    online: { label: "オフにする", act: "turn_off", color: dark ? "rgb(92, 245, 154)" : "rgb(30, 203, 99)", bg: dark ? "--ok-soft" : null, anim: dark ? ["none", "pw-glow"] : ["pw-breathe", "none"] },
    offline: { label: "オンにする", act: "turn_on", color: "--muted", bg: "--off-soft", anim: ["none", "none"] },
    error: { label: "オンにする", act: "turn_on", color: "--crit", bg: "--crit-soft", anim: ["none", "none"] },
  };
  const look = (sel) => page.evaluate((sel) => {
    const li = document.querySelector(sel);
    const btn = li.querySelector(":scope > .dpw");
    const slide = li.querySelector(":scope > .wslide");
    const svg = btn.querySelector("svg");
    const r = (el) => el.getBoundingClientRect();
    const list = document.getElementById("dlist");
    return {
      open: li.classList.contains("open"),
      shift: Math.round(r(li).left - r(slide).left),
      size: `${Math.round(r(btn).width)}x${Math.round(r(btn).height)}`,
      rowH: Math.round(r(slide).height),
      right: Math.round(r(list).left + list.clientWidth - r(btn).right),
      label: btn.getAttribute("aria-label"),
      act: btn.dataset.act,
      text: btn.textContent.trim(),
      icon: !!btn.querySelector(':scope > svg[data-icon="power"]') && btn.children.length === 1,
      state: [...li.querySelector(".row").classList].find((k) => k.startsWith("st-"))?.slice(3),
      color: getComputedStyle(btn).color,
      bg: getComputedStyle(btn).backgroundColor,
      anim: [getComputedStyle(btn).animationName, getComputedStyle(svg).animationName],
      dur: [getComputedStyle(btn).animationDuration, getComputedStyle(svg).animationDuration],
      ease: getComputedStyle(svg).animationTimingFunction,
      filter: getComputedStyle(svg).filter,
    };
  }, sel);
  const color = (v) => page.evaluate((v) => (v.startsWith("--") ? window.__color(v) : v), v);
  for (const id of scene.power) {
    const sel = `#dlist .dsw[data-swipe="${id}"]`;
    const box = await page.locator(`${sel} > .wslide`).boundingBox();
    if (!box) { wrong.push(`${id} の行にずらすボタンがない`); continue; }
    // 行の右寄りをつかんで、左へ 80px ずらして離す
    const x = box.x + box.width - 40, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x - 10 * i, y);
    await page.mouse.up();
    await page.waitForTimeout(300);
    const s = await look(sel);
    const w = WANT[s.state];
    if (!w) { wrong.push(`${id} の状態が違う: ${s.state}`); continue; }
    const at = `${id}（${s.state}）: `;
    if (!s.open || s.shift !== 64) wrong.push(`${at}ずらしても 64px 開かない: ${s.open} ${s.shift}`);
    if (s.size !== `64x${s.rowH}` || s.right !== 0) wrong.push(`${at}ボタンが行の右に幅 64px・行の高さいっぱいでない: ${s.size}（行 ${s.rowH}）右 ${s.right}`);
    if (!s.icon || s.text) wrong.push(`${at}ボタンの中身が電源の記号だけでない: 「${s.text}」`);
    if (s.label !== w.label || s.act !== w.act) wrong.push(`${at}読み上げ名かツールが違う: ${s.label} ${s.act}`);
    if (s.color !== (await color(w.color))) wrong.push(`${at}記号の色が ${w.color} でない: ${s.color}`);
    if (w.bg && s.bg !== (await color(w.bg))) wrong.push(`${at}地が ${w.bg} でない: ${s.bg}`);
    if (s.anim.join() !== w.anim.join()) wrong.push(`${at}揺らぎが違う: ${s.anim.join(", ")}`);
    if (s.state === "online") {
      const moving = s.anim.indexOf(dark ? "pw-glow" : "pw-breathe");
      if (s.dur[moving] !== "2.2s" || s.ease !== "cubic-bezier(0.37, 0, 0.63, 1)") wrong.push(`${at}揺らぎの周期か曲線が違う: ${s.dur.join(", ")} ${s.ease}`);
      if (!dark && s.filter === "none") wrong.push(`${at}明るい画面で記号に薄いにじみがない`);
    } else if (s.filter !== "none") wrong.push(`${at}光らせている: ${s.filter}`);
  }
  // 開いていない行のオンラインの人格のボタン（見えていない）は揺らさない。最後に開いたのはオフラインの行なので、オンラインの行は閉じている
  const anims = () => page.evaluate(() => [...document.querySelectorAll("#dlist .dpw.pw-online")].map((b) => ({ open: b.parentElement.classList.contains("open"), anim: [getComputedStyle(b).animationName, getComputedStyle(b.querySelector("svg")).animationName], filter: getComputedStyle(b.querySelector("svg")).filter })));
  const closed = (await anims()).filter((s) => !s.open);
  if (!closed.length) wrong.push("閉じた行にオンラインの人格の電源のボタンがない");
  if (closed.some((s) => s.anim.join() !== "none,none")) wrong.push(`閉じた行の電源のボタンが揺れている: ${JSON.stringify(closed)}`);
  // 全部をずらした形を撮る（開けるのは 1 行ずつなので、撮るときだけ行の位置と開いたマークを直に書く）。揺らぎは一番強い所（周期の半ば）で止める
  await page.evaluate((ids) => {
    for (const id of ids) {
      const li = document.querySelector(`#dlist .dsw[data-swipe="${id}"]`);
      if (!li) continue;
      li.classList.add("open");
      const slide = li.querySelector(":scope > .wslide");
      slide.style.transition = "none";
      slide.style.transform = "translateX(-64px)";
    }
  }, scene.power);
  await page.evaluate(() => { for (const a of document.getAnimations()) { if (a.animationName?.startsWith("pw-")) { a.currentTime = 1100; a.pause(); } } });
  await moveAway(page);
  await page.screenshot({ path: `${OUT}/${scene.name}-${page.viewportSize().width}-power.png` });
  // 動きを減らす設定では、開いた行でも揺らさず、オンラインの人格の記号は光らせたまま止める
  await page.emulateMedia({ reducedMotion: "reduce" });
  const still = (await anims()).filter((s) => s.open);
  await page.emulateMedia({ reducedMotion: null });
  if (!still.length) wrong.push("開いた行にオンラインの人格の電源のボタンがない");
  if (still.some((s) => s.anim.join() !== "none,none" || s.filter === "none")) wrong.push(`動きを減らす設定で揺らしているか、光っていない: ${JSON.stringify(still)}`);
  // 直に書いた形を戻す（コンソールが描き直すと、開いたマークは state のとおりに戻る）
  await page.evaluate(() => {
    for (const slide of document.querySelectorAll("#dlist .dsw > .wslide")) slide.style.transition = slide.style.transform = "";
    for (const a of document.getAnimations()) a.play();
  });
  return wrong;
}

/** グループに関わる表示が、場面の期待と合っているか。違う点を返す。 */
async function groupChecks(page, scene) {
  const wrong = [];
  const has = (selector) => page.evaluate((s) => !!document.querySelector(s), selector);
  if (scene.groups !== undefined && (await page.evaluate(() => !document.getElementById("dgroups").hidden)) !== scene.groups) wrong.push(scene.groups ? "絞り込みにグループがない" : "絞り込みにグループが出ている");
  // グループの ▾ は、担当を増やすシートのフォームの送るボタンにある
  await withSheet(page, async () => {
    if (scene.pick !== undefined && (await has("#splitForm .addsplit #splitPick")) !== scene.pick) wrong.push(scene.pick ? "送るボタンにグループの ▾ がない" : "送るボタンにグループの ▾ が出ている");
    if (scene.pick) {
      const pick = await page.$eval("#splitPick", (el) => ({ label: el.getAttribute("aria-label"), options: [...document.querySelectorAll("#splitPickMenu [data-pick]")].map((o) => o.textContent.trim()) }));
      if (pick.label !== "グループを選んで担当を増やす") wrong.push(`▾ のラベルが違う: ${pick.label}`);
      if (scene.pickOptions && pick.options.join() !== scene.pickOptions.join()) wrong.push(`▾ の選択肢が違う: ${pick.options.join(", ")}`);
    }
  });
  if (scene.tagged) {
    const tagged = await taggedRows(page);
    if (tagged.join() !== scene.tagged.join()) wrong.push(`グループの印の行が違う: ${tagged.join(", ")}`);
  }
  return wrong;
}

/**
 * 担当を増やすシートが今の画面の下端に付き、高さが画面から上に 56px（コンソールの px）残した高さまでか。
 * at は文言の頭に付ける場面の説明。開いている前提。違う点を返す。
 */
async function sheetPlace(page, at = "") {
  const s = await page.evaluate(() => {
    const r = document.getElementById("splitSheet").getBoundingClientRect();
    const z = document.documentElement.currentCSSZoom || 1;
    return { bottom: Math.round(innerHeight - r.bottom), top: r.top / z };
  });
  const wrong = [];
  if (s.bottom !== 0) wrong.push(`${at}シートが画面の下端に付いていない: ${s.bottom}`);
  if (s.top < 56 - 0.5) wrong.push(`${at}シートの上に 56px 残らない: ${s.top}`);
  return wrong;
}

/** 担当を増やすシートの形。開いている前提。違う点を返す。 */
async function sheetLook(page, scene) {
  const wrong = [...(await sheetPlace(page))];
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const main = scene.payloads.personas.find((p) => p.repo === me.repo && !p.role) ?? me;
  const s = await page.evaluate(() => {
    const colorOf = window.__color;
    const sheet = document.getElementById("splitSheet");
    const back = document.querySelector(".sheetback");
    const st = getComputedStyle(sheet);
    const kids = [...sheet.children];
    const title = document.getElementById("sheetTitle");
    const close = document.getElementById("sheetClose");
    const form = sheet.querySelector(":scope > #splitForm");
    const rect = (el) => el.getBoundingClientRect();
    return {
      back: back ? getComputedStyle(back).backgroundColor : null,
      backCovers: back ? rect(back).top === 0 && rect(back).left === 0 && rect(back).width === innerWidth && rect(back).height === innerHeight : false,
      maxHeight: st.maxHeight,
      look: st.backgroundColor === colorOf("--bg") && st.borderTopLeftRadius === "20px" && st.borderTopRightRadius === "20px" && st.borderBottomLeftRadius === "0px" && st.boxShadow !== "none",
      scrolls: st.overflowY === "auto" && sheet.scrollHeight > sheet.clientHeight,
      dialog: sheet.getAttribute("role") === "dialog" && sheet.getAttribute("aria-modal") === "true" && sheet.getAttribute("aria-labelledby") === "sheetTitle",
      order: kids.map((k) => k.className.split(" ")[0]).join(),
      // 下へ引いてもコンソールを読み直させない
      overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY === "contain",
      title: title ? [title.textContent, getComputedStyle(title).fontSize, getComputedStyle(title).fontWeight].join() : null,
      close: close ? { size: `${rect(close).width}x${rect(close).height}`, round: getComputedStyle(close).borderTopLeftRadius === "50%", bg: getComputedStyle(close).backgroundColor === colorOf("--surface-2"), label: close.getAttribute("aria-label"), right: Math.round(rect(close).right - rect(title.parentElement).right) } : null,
      // フォームはタイトル・線・地を付けず、シートの地にそのまま置く。左右の端はシートのタイトルの左右の端に揃う
      form: form ? {
        h3: !!form.querySelector("h3"),
        // フォームの一番上は名前のフィールド（グループの行は置かない）
        first: form.firstElementChild?.matches("label.field") ?? false,
        bare: getComputedStyle(form).borderTopWidth === "0px" && getComputedStyle(form).backgroundColor === "rgba(0, 0, 0, 0)",
        edges: Math.round(rect(form).left - rect(title.parentElement).left) === 0 && Math.round(rect(form).right - rect(title.parentElement).right) === 0,
      } : null,
      inert: document.querySelector(".layout").inert,
      focused: document.activeElement?.id ?? null,
    };
  });
  if (s.back !== "rgba(19, 19, 19, 0.32)" || !s.backCovers) wrong.push(`後ろが rgba(19,19,19,.32) で暗くなっていない: ${s.back}`);
  if (!s.look) wrong.push("シートが --bg の地・上の角丸 20px・--shadow-lg でない");
  if (!s.dialog) wrong.push("シートが題を名前にした dialog でない");
  if (s.scrolls) wrong.push("シートが中身に合わせた高さでない");
  // シートの内容は、タイトルの段と担当を増やすフォームだけ
  if (s.order !== "shead,split") wrong.push(`シートの中の並びが違う: ${s.order}`);
  if (!s.overscroll) wrong.push("シートを開いている間、html に overscroll-behavior-y: contain がない");
  if (s.title !== `${main.display_name} に担当を増やす,17px,700`) wrong.push(`題が違う: ${s.title}`);
  if (!s.close || s.close.size !== "40x40" || !s.close.round || !s.close.bg || s.close.label !== "閉じる" || s.close.right !== 0) wrong.push(`閉じるボタンが右の 40px の --surface-2 の丸でない: ${JSON.stringify(s.close)}`);
  if (!s.form) wrong.push("シートに担当を増やすフォームがない");
  else {
    if (s.form.h3) wrong.push("フォームの中に題（h3）が残っている");
    if (!s.form.first) wrong.push("フォームの一番上が名前の欄でない（グループの行が残っている）");
    if (!s.form.bare) wrong.push("フォームに線か地が付いている");
    if (!s.form.edges) wrong.push("フォームの左右の端がシートの題の段の左右の端に揃っていない");
  }
  if (!s.inert) wrong.push("シートを開いている間も後ろを押せる");
  return wrong;
}

/**
 * 担当を増やすシートを開いて fn を呼び、開く前に閉じていれば閉じ直す。fn の結果を返す。
 * ドロワーを開いたまま（ボタンの上に暗い所がある）でも開けるよう、DOM から押す。
 */
async function withSheet(page, fn) {
  const opened = !(await page.evaluate(() => !!document.getElementById("splitSheet")));
  if (opened) {
    await page.evaluate(() => document.getElementById("pact-split").click());
    await page.waitForSelector("#splitSheet");
  }
  const result = await fn();
  if (opened) await page.evaluate(() => document.getElementById("sheetClose")?.click());
  return result;
}

/**
 * 担当を増やすシートを、見出しのバーの人格のメニューの「担当を増やす」で開く。フォームの名前のフィールドにフォーカスしているかを確かめる。違う点を返す。
 */
async function openSheet(page) {
  await page.click("#personaPick");
  await page.click("#pact-split");
  await page.waitForSelector("#splitSheet");
  // 下から出る動きが終わるのを待つ
  await page.waitForFunction(() => document.getElementById("splitSheet").getAnimations().every((a) => a.playState === "finished"));
  const s = await page.evaluate(() => ({ focused: document.activeElement?.id ?? null, form: !!document.getElementById("splitForm"), menu: !document.getElementById("personaMenu").hidden }));
  const wrong = [];
  if (!s.form || s.focused !== "splitName") wrong.push(`「担当を増やす」でシートを開いても、フォームの名前の欄にフォーカスしない: ${JSON.stringify(s)}`);
  if (s.menu) wrong.push("シートを開いても人格のメニューが閉じない");
  return wrong;
}

/** 担当を増やすシートを × で閉じる。閉じた後、見出しのバーの「⌄」にフォーカスが戻るか。違う点を返す。 */
async function closeSheet(page) {
  await page.click("#sheetClose");
  await page.waitForSelector("#splitSheet", { state: "detached" });
  const s = await page.evaluate(() => ({ focused: document.activeElement?.id ?? null, inert: document.querySelector(".layout").inert }));
  const wrong = [];
  if (s.focused !== "personaPick") wrong.push(`シートを閉じても見出しの帯の「⌄」にフォーカスが戻らない: ${s.focused}`);
  if (s.inert) wrong.push("シートを閉じても後ろを押せない");
  return wrong;
}

/**
 * 画面の高さが縮んだとき（画面の高さを 450px にする）の担当を増やすシートの形。シートが縮んだ画面の下端に付き、上に 56px 残る高さまでで、
 * シートの中をスクロールせずに、名前のフィールドと送るボタンがどちらもシートと画面の中に見えるか。確かめた後は画面の大きさを戻す。開いている前提。違う点を返す。
 */
async function sheetWhenShort(page) {
  const size = page.viewportSize();
  const wrong = [];
  try {
    await page.setViewportSize({ width: size.width, height: 450 });
    await page.waitForTimeout(100);
    wrong.push(...(await sheetPlace(page, "画面が縮むと、")));
    const s = await page.evaluate(() => {
      const sheet = document.getElementById("splitSheet");
      const name = document.getElementById("splitName");
      const submit = sheet.querySelector('#splitForm button[type="submit"]');
      const r = sheet.getBoundingClientRect();
      const inView = (el) => {
        if (!el) return false;
        const b = el.getBoundingClientRect();
        return b.top >= Math.max(r.top, 0) && b.bottom <= Math.min(r.bottom, innerHeight);
      };
      return { scrolls: sheet.scrollHeight > sheet.clientHeight, name: inView(name), submit: inView(submit) };
    });
    if (s.scrolls) wrong.push("画面が縮むと、シートの中がスクロールする");
    if (!s.name || !s.submit) wrong.push(`画面が縮むと、名前の欄と送るボタンが一緒に見えない: ${JSON.stringify(s)}`);
  } finally {
    await page.setViewportSize(size);
    await page.waitForTimeout(100);
  }
  return wrong;
}

/**
 * 担当を増やすシートを開いて形を確かめ、閉じる。scene.sheet なら開いた画面を撮る。
 * 開いている間は、後ろの流れが（暗い所の上でホイールを回しても）スクロールしない。暗い所、フォームの「キャンセル」、Esc でも閉じる。違う点を返す。
 */
async function sheetChecks(page, scene) {
  const wrong = [...(await openSheet(page))];
  wrong.push(...(await sheetLook(page, scene)));
  if (scene.sheet) {
    await shoot(page, scene, "sheet");
    // 引き継ぎ元のメニューを開いた形も撮る（#678）。Esc でメニューだけを閉じる
    await page.click("#splitFrom");
    await page.waitForSelector("#splitFromMenu:not([hidden])");
    await shoot(page, scene, "sheet-from");
    await page.keyboard.press("Escape");
    if (await page.evaluate(() => !document.getElementById("splitFromMenu").hidden)) wrong.push("引き継ぎ元のメニューが Esc で閉じない");
    await page.evaluate(() => document.getElementById("splitName").focus());
  }
  wrong.push(...(await sheetWhenShort(page)));
  const flowTop = () => page.evaluate(() => (document.getElementById("flow") ?? document.getElementById("wpane"))?.scrollTop ?? null);
  const top0 = await flowTop();
  await page.mouse.move(8, 60);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(100);
  if ((await flowTop()) !== top0) wrong.push("シートを開いている間に後ろがスクロールした");
  wrong.push(...(await closeSheet(page)));
  await openSheet(page);
  await page.mouse.click(8, 8);
  if (await page.evaluate(() => !!document.getElementById("splitSheet"))) wrong.push("暗い所を押しても閉じない");
  await openSheet(page);
  await page.click("[data-split-cancel]");
  if (await page.evaluate(() => !!document.getElementById("splitSheet"))) wrong.push("「キャンセル」で閉じない");
  else if ((await page.evaluate(() => document.activeElement?.id ?? null)) !== "personaPick") wrong.push("「キャンセル」で閉じても見出しの帯の「⌄」にフォーカスが戻らない");
  await openSheet(page);
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => !!document.getElementById("splitSheet"))) wrong.push("Esc で閉じない");
  // Esc で閉じると、戻ったフォーカスの枠が出る。後の撮影に残さないよう外す
  await page.evaluate(() => document.activeElement?.blur());
  return wrong;
}

/** ログの流れに並ぶ記録の文（上から、つまり古い順）と、絞り込みのメニューの状態。 */
async function feedState(page) {
  return page.evaluate(() => ({
    texts: [...document.querySelectorAll("#flow .stream > .ev .evt")].map((s) => s.textContent),
    danger: [...document.querySelectorAll("#flow .stream > .ev.danger .evt")].map((s) => s.textContent),
    pressed: [...document.querySelectorAll("#feedMenu .seg button")].filter((b) => b.getAttribute("aria-checked") === "true").map((b) => b.textContent),
    none: document.querySelector("#flow > .none")?.textContent ?? null,
    open: !document.getElementById("feedMenu")?.hidden,
    expanded: document.getElementById("feedPick")?.getAttribute("aria-expanded"),
    heading: !!document.querySelector(".logsec .phd"),
    label: document.querySelector(".logsec")?.getAttribute("aria-labelledby"),
  }));
}

/**
 * 開いた絞り込みのメニューの、tool と question の行。違う点を返す。
 * tool は web の後ろで、アイコンはツールボックス（取っ手の付いた箱）。question は一番下で、アイコンは質問のカードと同じ「?」。常にオンで押せず（aria-disabled）、行全体を灰色にする。
 * 押しても何も変わらず、メニューは開いたまま。
 */
async function feedMenuExtraChecks(page) {
  const wrong = [];
  const read = () => page.evaluate(() => {
    const menu = document.getElementById("feedMenu");
    const rows = [...menu.querySelectorAll(".dmenu-g button")];
    const q = document.getElementById("feedTag-question");
    const tool = document.querySelector("#feedTag-tool .ic svg");
    const probe = document.createElement("span");
    probe.style.color = "var(--muted)";
    document.body.appendChild(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return {
      open: !menu.hidden,
      last: rows.at(-1)?.id ?? null,
      afterWeb: document.getElementById("feedTag-web")?.nextElementSibling?.id ?? null,
      tool: !!tool && !!tool.querySelector("rect") && tool.querySelectorAll("path").length === 2,
      q: q ? { checked: q.getAttribute("aria-checked"), disabled: q.getAttribute("aria-disabled"), tag: q.hasAttribute("data-feed-tag"), text: q.textContent.trim(), icon: !!q.querySelector('.ic svg circle[r="6"]'), color: getComputedStyle(q).color === muted, dim: Number(getComputedStyle(q).opacity) < 1, bg: getComputedStyle(q).backgroundColor } : null,
      checked: rows.filter((r) => r.dataset.feedTag && r.getAttribute("aria-checked") === "true").map((r) => r.dataset.feedTag).join(),
    };
  });
  const at = await read();
  if (at.afterWeb !== "feedTag-tool") wrong.push(`tool が web の後ろにない: ${at.afterWeb}`);
  if (!at.tool) wrong.push("tool のアイコンがツールボックスでない");
  if (at.last !== "feedTag-question") wrong.push(`メニューの一番下が question でない: ${at.last}`);
  if (!at.q || at.q.checked !== "true" || at.q.disabled !== "true" || at.q.tag || at.q.text !== "question" || !at.q.icon) wrong.push(`question の行が、常にオンで押せない形でない: ${JSON.stringify(at.q)}`);
  else if (!at.q.color || !at.q.dim) wrong.push(`question の行が灰色でない: ${JSON.stringify(at.q)}`);
  // aria-disabled の行は Playwright が押すのを待ち続けるので、待たずに押す
  await page.click("#feedTag-question", { force: true });
  await page.waitForTimeout(100);
  const after = await read();
  if (!after.open) wrong.push("question を押すとメニューが閉じる");
  if (after.checked !== at.checked || after.q?.checked !== "true") wrong.push(`question を押すと選びが変わる: ${after.checked}`);
  // 撮る形に合わせ、フォーカスをボタンに戻す
  await page.focus("#feedPick");
  return wrong;
}

/** 段の時刻の書き方。1 時間以内は「n分前」、今日と昨日は「今日 9:12」、それより前は日付。 */
const STAMP = /^(たった今|\d+分前|今日 \d+:\d\d|昨日 \d+:\d\d|\d+\/\d+ \d+:\d\d|\d+\/\d+\/\d+ \d+:\d\d)$/;

/** 最近の記録の表示と、タグの絞り込みが場面の期待と合っているか。違う点を返す。scene.feed などは新しい順に書くので、上から（古い順）に読み替える。 */
async function feedChecks(page, scene) {
  const wrong = [];
  const f = await feedState(page);
  if (f.heading) wrong.push("出来事の見出しの行が残っている");
  if (f.label !== "tab-log") wrong.push(`ログの読み上げのラベルがタブでない: ${f.label}`);
  if (scene.feed && f.texts.join() !== [...scene.feed].reverse().join()) wrong.push(`出来事の並びが違う: ${f.texts.join(", ")}`);
  if (scene.feed && f.pressed.join() !== (scene.pressed ?? "すべて")) wrong.push(`初めの切り替えが${scene.pressed ?? "すべて"}でない: ${f.pressed.join(", ")}`);
  const times = await page.$$eval("#flow .stream > .sep .btime", (els) => els.map((el) => el.textContent));
  const badTimes = times.filter((t) => !STAMP.test(t));
  if (badTimes.length) wrong.push(`段の時刻の書き方が違う: ${badTimes.join(", ")}`);
  // 1 列では、絞り込みを見出しのバーの右端の「絞り込み すべて ⌄」の 1 つのボタンにまとめる
  // 「すべて」とも「重要」とも違うときは、選んだタグの数（場面の feedName。なければ 6 個: 前の保存に talk を足した形）
  const fname = scene.feedName ?? (scene.pressed === "" ? "タグ 6" : scene.pressed ?? "すべて");
  wrong.push(...(await pickChecks(page, "feedPick", `絞り込み（${fname}）`, fname)).map((w) => `絞り込みのボタン: ${w}`));
  if (scene.danger) {
    if (f.danger.join() !== [...scene.danger].reverse().join()) wrong.push(`danger の行が違う: ${f.danger.join(", ")}`);
    const look = await page.$eval("#flow .stream > .ev.danger .evt", (el) => {
      const s = getComputedStyle(el);
      const probe = document.createElement("span");
      probe.style.color = "var(--crit)";
      el.appendChild(probe);
      const crit = getComputedStyle(probe).color;
      probe.remove();
      return { weight: Number(s.fontWeight), same: s.color === crit };
    });
    if (look.weight < 600 || !look.same) wrong.push("danger の文が太字の --crit でない");
    // 一番新しい danger の行（流れの一番下）
    const icons = await page.$$eval("#flow .stream > .ev.danger .ics", (els) => els.map((el) => ({ label: el.getAttribute("aria-label"), title: el.getAttribute("title"), n: el.querySelectorAll("svg").length })).at(-1));
    if (icons.label !== "danger shell" || icons.title !== "danger shell" || icons.n !== 2) wrong.push(`アイコンの並びが違う: ${JSON.stringify(icons)}`);
  }
  if (scene.links) wrong.push(...(await linkChecks(page, scene)));
  if (scene.important) {
    const marks = await page.evaluate(() => {
      const color = (v) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${v})`;
        document.body.appendChild(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      };
      const rows = [...document.querySelectorAll("#flow .stream > .ev")].filter((li) => li.querySelector(".ic.important"));
      const alert = document.querySelector("#flow .stream .ic.alert");
      return {
        texts: rows.map((li) => li.querySelector(".evt").textContent),
        weights: rows.map((li) => getComputedStyle(li.querySelector(".evt")).fontWeight),
        // important の文は --fg（danger の付いた行は --crit）
        fg: rows.every((li) => li.classList.contains("danger") || getComputedStyle(li.querySelector(".evt")).color === color("--fg")),
        first: rows.every((li) => li.querySelector(".ics .ic").classList.contains("important")),
        colors: rows.every((li) => getComputedStyle(li.querySelector(".ic.important")).color === color("--mark")),
        filled: rows.every((li) => getComputedStyle(li.querySelector(".ic.important path")).fill === color("--mark")),
        alert: alert ? getComputedStyle(alert).color === color("--alert-ic") && getComputedStyle(alert.querySelector("path")).fill === color("--alert-ic") && getComputedStyle(alert.querySelector("path + path")).stroke === color("--surface") : null,
      };
    });
    if (marks.texts.join() !== [...scene.important].reverse().join()) wrong.push(`important の行が違う: ${marks.texts.join(", ")}`);
    if (marks.weights.some((w) => w !== "400")) wrong.push(`important の文が太字になっている: ${marks.weights.join()}`);
    if (!marks.fg) wrong.push("important の文が --fg でない");
    if (!marks.first) wrong.push("important の星がアイコンの先頭にない");
    if (!marks.colors || !marks.filled) wrong.push("important の星が --mark の塗りでない");
    if (marks.alert === false) wrong.push("alert のアイコンが --alert-ic の塗りに --surface の「!」でない");
  }
  if (scene.web) {
    // web の記録は地球の線画（--muted）を付ける
    const globe = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--muted)";
      document.body.appendChild(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      const rows = [...document.querySelectorAll("#flow .stream > .ev")].filter((li) => li.querySelector(".ic.web"));
      return {
        n: rows.length,
        shape: rows.every((li) => {
          const ic = li.querySelector(".ic.web");
          const svg = ic.querySelector("svg");
          return getComputedStyle(ic).color === muted && svg.getAttribute("stroke-width") === "1.6" && svg.querySelector('circle[r="5.5"]') && svg.querySelectorAll("path").length === 2;
        }),
      };
    });
    if (globe.n !== 2 || !globe.shape) wrong.push(`web の出来事に地球のアイコンが付いていない: ${JSON.stringify(globe)}`);
  }
  if (scene.tool) {
    // tool の記録は、行の頭にツールボックスの線画（--muted。取っ手の付いた箱）を付ける。読み上げ名は tool
    const box = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--muted)";
      document.body.appendChild(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      const rows = [...document.querySelectorAll("#flow .stream > .ev")].filter((li) => li.querySelector(".ic.tool"));
      return {
        texts: rows.map((li) => li.querySelector(".evt").textContent),
        shape: rows.every((li) => {
          const ic = li.querySelector(".ic.tool");
          const svg = ic.querySelector("svg");
          return getComputedStyle(ic).color === muted && svg.querySelector("rect") && svg.querySelectorAll("path").length === 2 && li.querySelector(".ics").getAttribute("aria-label") === "tool";
        }),
      };
    });
    if (box.texts.join() !== [...scene.tool].reverse().join() || !box.shape) wrong.push(`tool の出来事にツールボックスのアイコンが付いていない: ${JSON.stringify(box)}`);
    // パスの記録（#788）は、パスを頭の側から切り（右端のファイル名を見せる）、「を編集した」「に書き込んだ」は切らずに行の中に収める
    const paths = await page.evaluate(() =>
      [...document.querySelectorAll("#flow .stream > .ev .evt.evpath")].map((evt) => {
        const p = evt.querySelector(".evp");
        const v = evt.querySelector(".evv");
        const pb = p.getBoundingClientRect();
        const vb = v.getBoundingClientRect();
        const eb = evt.getBoundingClientRect();
        const bdi = p.querySelector("bdi").getBoundingClientRect();
        const cut = p.scrollWidth > p.clientWidth;
        return {
          text: evt.textContent,
          verb: vb.width > 0 && v.scrollWidth <= Math.ceil(vb.width) && vb.right <= eb.right + 0.5 && vb.left >= pb.right - 0.5,
          // 切ったときは、パスの右端（ファイル名）が見えていて、頭の側がはみ出す
          head: !cut || (Math.abs(bdi.right - pb.right) < 1 && bdi.left < pb.left),
          rtl: getComputedStyle(p).direction === "rtl" && getComputedStyle(p).textOverflow === "ellipsis",
        };
      }),
    );
    const want = scene.tool.filter((t) => / (を編集した|に書き込んだ)$/.test(t)).length;
    if (paths.length !== want || !paths.every((p) => p.verb && p.head && p.rtl)) wrong.push(`パスの出来事の切り方が違う: ${JSON.stringify(paths)}`);
  }
  if (scene.feedOpen) {
    await page.click("#feedPick");
    await page.waitForSelector("#feedMenu:not([hidden])");
    const at = await page.evaluate(() => {
      const btn = document.getElementById("feedPick").getBoundingClientRect();
      const el = document.getElementById("feedMenu");
      const menu = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const seg = el.querySelector(".seg");
      const rows = [...el.querySelectorAll("[data-feed-tag]")];
      return {
        right: Math.round(btn.right - menu.right),
        top: Math.round(menu.top - btn.bottom),
        width: menu.width,
        radius: s.borderTopLeftRadius,
        first: el.firstElementChild === seg && Math.round(seg.getBoundingClientRect().width) === Math.round(el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)),
        presets: [...seg.querySelectorAll("button")].map((b) => b.textContent).join(),
        heights: [...new Set(rows.map((r) => r.getBoundingClientRect().height))].join(),
        tags: rows.map((r) => r.dataset.feedTag),
        checked: rows.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.dataset.feedTag),
        bg: rows.map((r) => getComputedStyle(r).backgroundColor),
        weights: rows.map((r) => getComputedStyle(r).fontWeight),
        focused: document.activeElement?.id ?? null,
      };
    });
    wrong.push(...(await feedMenuExtraChecks(page)));
    if (at.right !== 0 || at.top !== 6) wrong.push(`メニューがボタンの 6px 下に、右端を揃えて開かない: 右 ${at.right}px、上 ${at.top}px`);
    if (at.width !== 224 || at.radius !== "16px") wrong.push(`メニューが幅 224px・角丸 16px でない: ${at.width} ${at.radius}`);
    if (!at.first || at.presets !== "すべて,重要") wrong.push(`メニューの一番上に幅いっぱいの「すべて | 重要」がない: ${at.presets}`);
    if (at.heights !== "36") wrong.push(`タグの行の高さが 36px でない: ${at.heights}`);
    if (at.tags.join() !== TAG_ORDER.join()) wrong.push(`タグのメニューの並びが違う: ${at.tags.join()}`);
    if (at.checked.join() !== TAG_ORDER.join()) wrong.push(`初めの「すべて」で選ぶタグが違う: ${at.checked.join()}`);
    if (new Set(at.bg).size !== 1 || new Set(at.weights).size !== 1) wrong.push("選んだ行に背景か太字が付いている");
    if (at.focused !== "feedPick") wrong.push(`開くとフォーカスがボタンから動く: ${at.focused}`);
    if ((await feedState(page)).expanded !== "true") wrong.push("ボタンが開いた状態になっていない");
    // 画面が低い（横持ち）と、メニューはフッターの上端までに収まり、越える分はメニューの中でスクロールする
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: 330 });
    await page.waitForTimeout(100);
    const low = await page.evaluate(() => {
      const menu = document.getElementById("feedMenu");
      const r = menu.getBoundingClientRect();
      return { foot: window.innerHeight - 84, bottom: Math.round(r.bottom), scrolls: getComputedStyle(menu).overflowY === "auto" && menu.scrollHeight > menu.clientHeight };
    });
    if (low.bottom > low.foot || !low.scrolls) wrong.push(`低い画面で、メニューがフッターの上端までに収まらない: ${JSON.stringify(low)}`);
    await page.setViewportSize(size);
    await page.waitForTimeout(100);
  }
  return wrong;
}

/** ログの流れを上から順に読む。段は「段」か「段 <絵文字> <名前>」、吹き出しは「← 文」「→ 文」（要約がまだなければ「…」）、記録は「・文」。 */
async function streamRows(page) {
  return page.$$eval("#flow .stream > li", (lis) =>
    lis.map((li) => {
      if (li.classList.contains("sep")) return li.classList.contains("who") ? `段 ${li.querySelector(".bem").textContent} ${li.querySelector(".bname").textContent}` : "段";
      if (li.classList.contains("msg")) {
        const bub = li.querySelector(".bub");
        return `${li.classList.contains("sent") ? "→" : "←"} ${bub.classList.contains("pending") ? "…" : bub.textContent}`;
      }
      const n = li.querySelector(".evn");
      return `・${li.querySelector(".evt").textContent}${n ? ` ${n.textContent}` : ""}`;
    }),
  );
}

/** まとめた行（scene.repeat）: 数は文の後ろに 1 行で収まり、文を切っても見え、色と太さは文と同じ。段の時刻はまとめた中で一番新しい記録のもの。違う点を返す。 */
async function repeatChecks(page, scene) {
  const wrong = [];
  // 場面を作ってから撮るまでに時計が進むので、読む前と後の「n分前」をどちらも受ける
  const ago = () => `${Math.floor((Date.now() - scene.repeatAt) / 60_000)}分前`;
  const times = [ago()];
  const s = await page.evaluate(() => {
    const css = (el) => getComputedStyle(el);
    return {
      rows: [...document.querySelectorAll("#flow .stream > .ev")].filter((li) => li.querySelector(".evn")).map((li) => {
        const t = li.querySelector(".evt"), n = li.querySelector(".evn"), open = li.querySelector(".evopen");
        const tr = t.getBoundingClientRect(), nr = n.getBoundingClientRect(), or = open.getBoundingClientRect();
        return {
          text: n.textContent,
          after: Math.round(nr.left - tr.right),
          inside: nr.right <= or.right + 0.5 && n.scrollWidth <= n.clientWidth && nr.height <= 24,
          clipped: t.scrollWidth > t.clientWidth,
          same: css(n).color === css(t).color && css(n).fontWeight === css(t).fontWeight && css(n).fontSize === css(t).fontSize,
        };
      }),
      first: document.querySelector("#flow .stream > .sep .btime")?.textContent,
    };
  });
  if (s.rows.length !== 3) wrong.push(`まとめた行が 3 つでない: ${s.rows.length}`);
  for (const r of s.rows) {
    if (r.after !== 4) wrong.push(`数「${r.text}」と文の間が 4px でない: ${r.after}`);
    if (!r.inside) wrong.push(`数「${r.text}」が行に収まっていない`);
    if (!r.same) wrong.push(`数「${r.text}」の色・太さ・大きさが文と違う`);
  }
  if (!s.rows.some((r) => r.clipped)) wrong.push("長い文を切ったまとめた行がない");
  times.push(ago());
  if (!times.includes(s.first)) wrong.push(`先頭の段の時刻が、まとめた中で一番新しい出来事のもの（${times[0]}）でない: ${s.first}`);
  return wrong;
}

/** 流れの一番下からの距離。 */
const flowDist = (page) => page.$eval("#flow", (el) => el.scrollHeight - el.scrollTop - el.clientHeight);

/** ログの流れが、場面の期待（scene.stream）どおりの並びと見た目か。違う点を返す。 */
async function streamChecks(page, scene) {
  const wrong = [];
  const rows = await streamRows(page);
  if (rows.join("\n") !== scene.stream.join("\n")) wrong.push(`流れの並びが違う: ${rows.join(" | ")}`);
  if (scene.pressed !== undefined) {
    const pressed = (await feedState(page)).pressed.join();
    if (pressed !== scene.pressed) wrong.push(`初めの切り替えが「${scene.pressed}」でない: ${pressed}`);
  }
  if ((await flowDist(page)) >= 2) wrong.push(`開いたときに一番下を見せていない: ${await flowDist(page)}`);
  const s = await page.evaluate(() => {
    const colorOf = window.__color;
    const css = (el) => getComputedStyle(el);
    const stream = document.querySelector("#flow .stream");
    const sr = stream.getBoundingClientRect();
    const msgs = [...stream.querySelectorAll(":scope > .msg")];
    const seps = [...stream.querySelectorAll(":scope > .sep")];
    const evs = [...stream.querySelectorAll(":scope > .ev")];
    return {
      // 受けたものは左、送ったものは右。幅は流れの 86% まで
      sides: msgs.every((li) => {
        const r = li.querySelector(".bub").getBoundingClientRect();
        return (li.classList.contains("sent") ? Math.abs(r.right - sr.right) < 1 : Math.abs(r.left - sr.left) < 1) && r.width <= sr.width * 0.86 + 1;
      }),
      button: msgs.every((li) => li.querySelector(".bub").tagName === "BUTTON"),
      received: msgs.filter((li) => li.classList.contains("received")).every((li) => {
        const b = css(li.querySelector(".bub"));
        return b.backgroundColor === colorOf("--surface") && b.borderTopWidth === "1px" && b.borderTopColor === colorOf("--line") && b.borderTopLeftRadius === "16px" && b.borderBottomRightRadius === "16px" && b.borderBottomLeftRadius === "6px";
      }),
      sent: msgs.filter((li) => li.classList.contains("sent")).every((li) => {
        const b = css(li.querySelector(".bub"));
        return b.backgroundColor === colorOf("--accent-soft") && b.borderTopLeftRadius === "16px" && b.borderBottomLeftRadius === "16px" && b.borderBottomRightRadius === "6px";
      }),
      text: [...new Set(msgs.map((li) => `${css(li.querySelector(".bub")).fontSize} ${css(li.querySelector(".bub")).lineHeight}`))].join(),
      // 吹き出しどうしの間は 7px
      gaps: msgs.filter((li) => li.previousElementSibling?.classList.contains("msg")).map((li) => Math.round(li.getBoundingClientRect().top - li.previousElementSibling.getBoundingClientRect().bottom)),
      // 段: 先頭は線なし、ほかは幅いっぱいの --line の線と、その下 12px
      first: seps[0] === stream.firstElementChild && css(seps[0]).borderTopWidth === "0px",
      lines: seps.slice(1).every((li) => css(li).borderTopWidth === "1px" && css(li).borderTopColor === colorOf("--line") && css(li).paddingTop === "12px"),
      lineAbove: seps.slice(1).map((li) => Math.round(li.getBoundingClientRect().top - li.previousElementSibling.getBoundingClientRect().bottom)),
      // 続く記録の行は、重ならず間もあけない
      evGaps: evs.filter((li) => li.previousElementSibling?.classList.contains("ev")).map((li) => Math.round(li.getBoundingClientRect().top - li.previousElementSibling.getBoundingClientRect().bottom)),
      who: seps.filter((li) => li.classList.contains("who")).every((li) => {
        const name = css(li.querySelector(".bname"));
        return name.fontSize === "16px" && name.color === colorOf("--fg") && css(li.querySelector(".bem")).fontSize === "18px";
      }),
      times: seps.map((li) => {
        const t = li.querySelector(".btime");
        return { text: t.textContent, look: css(t).fontSize === "12.5px" && css(t).color === colorOf("--muted"), right: Math.abs(t.getBoundingClientRect().right - (sr.right - 4)) < 1 };
      }),
      // 段の線は流れの左右の余白の外まで、画面の左右の端まで。相手の名前は流れの左端から 4px
      edges: (() => {
        const flow = document.getElementById("flow"), left = flow.getBoundingClientRect().left + flow.clientLeft, right = left + flow.clientWidth;
        const bad = seps.filter((li) => { const r = li.getBoundingClientRect(); return Math.abs(r.left - left) >= 1 || Math.abs(r.right - right) >= 1; }).map((li) => li.querySelector(".btime").textContent);
        const names = seps.filter((li) => li.querySelector(".bwho")).filter((li) => Math.abs(li.querySelector(".bwho").getBoundingClientRect().left - (sr.left + 4)) >= 1).map((li) => `名前 ${li.querySelector(".btime").textContent}`);
        return [...bad, ...names];
      })(),
      // 記録: 1 行、14px、--muted（重さの段は除く）。行頭のアイコンは 15px
      evs: evs.every((li) => {
        const t = li.querySelector(".evt");
        const plain = !li.matches(".imp, .alert, .danger");
        const ic = li.querySelector(".ics svg");
        return css(t).fontSize === "14px" && (!plain || css(t).color === colorOf("--muted")) && t.getBoundingClientRect().height <= 24 && (!ic || ic.getBoundingClientRect().width === 15);
      }),
      clipped: evs.filter((li) => li.querySelector(".evt").scrollWidth > li.querySelector(".evt").clientWidth).every((li) => css(li.querySelector(".evt")).textOverflow === "ellipsis"),
      alert: evs.filter((li) => li.matches(".alert")).every((li) => css(li.querySelector(".evt")).color === colorOf("--fg")),
      danger: evs.filter((li) => li.matches(".danger")).every((li) => css(li.querySelector(".evt")).color === colorOf("--crit") && Number(css(li.querySelector(".evt")).fontWeight) >= 600),
      pending: [...stream.querySelectorAll(".bub.pending")].map((b) => {
        const dots = b.querySelector(".dots");
        return dots?.getAttribute("role") === "img" && dots.getAttribute("aria-label") === "要約を作っています" && dots.querySelectorAll("i").length === 3 && css(dots.querySelector("i")).animationName === "dotblink";
      }),
    };
  });
  if (!s.sides) wrong.push("吹き出しが、受けたもの左・送ったもの右・幅 86% までになっていない");
  if (!s.button) wrong.push("吹き出しが押せる部品（button）でない");
  if (!s.received) wrong.push("受けた吹き出しが --surface の地・--line の枠・角丸 16px（左下 6px）でない");
  if (!s.sent) wrong.push("送った吹き出しが --accent-soft の地・角丸 16px（右下 6px）でない");
  if (s.text && s.text !== "16px 24.8px") wrong.push(`吹き出しの字が 16px・行の高さ 1.55 でない: ${s.text}`);
  if (s.gaps.some((g) => g !== 7)) wrong.push(`吹き出しどうしの間が 7px でない: ${s.gaps.join()}`);
  if (!s.first) wrong.push("流れの先頭の段に線がある");
  if (!s.lines) wrong.push("段の線が 1px の --line で、その下 12px になっていない");
  if (s.lineAbove.some((g) => g !== 12)) wrong.push(`段の線の上が 12px でない: ${s.lineAbove.join()}`);
  if (s.evGaps.some((g) => g !== 0)) wrong.push(`続く出来事の行の間が 0px でない: ${s.evGaps.join()}`);
  if (!s.who) wrong.push("段の相手の名前が 16px の --fg、絵文字が 18px でない");
  for (const t of s.times) {
    if (!STAMP.test(t.text)) wrong.push(`段の時刻の書き方が違う: ${t.text}`);
    if (!t.look || !t.right) wrong.push(`段の時刻が右端の 12.5px の --muted でない: ${t.text}`);
  }
  if (s.edges.length) wrong.push(`段の線が画面の端まで届いていないか、名前の位置が違う: ${s.edges.join(", ")}`);
  if (!s.evs) wrong.push("出来事が 1 行・14px・--muted・アイコン 15px でない");
  if (!s.clipped) wrong.push("長い出来事の文が「…」で切れていない");
  if (!s.alert) wrong.push("alert の出来事の文が --fg でない");
  if (!s.danger) wrong.push("danger の出来事の文が太字の --crit でない");
  if (s.pending.length !== (scene.pending ?? 0) || !s.pending.every(Boolean)) wrong.push(`要約がまだない吹き出しの点が違う: ${s.pending.join()}`);
  return wrong;
}

/** 指で (x, y) に触れて、ms ミリ秒置いてから離す。 */
async function touchHold(page, x, y, ms) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/**
 * 要約のフラグ（#452。scene.flagOp）。フラグの付いた吹き出し（flagged。作り直している間の点の吹き出しも）の外側（受けたものは右、送ったものは左）に、--accent で塗った 14px の旗を出し、ボタンは添えない。
 * フラグのない吹き出し（flag）を指で長押しすると、詳細を開かずに、吹き出しの下（端を揃えて）に「要約がおかしい」の 1 項目のメニューを出す（-menu-flag）。
 * 選ぶと flag_digest でフラグを付けて旗を出す（-flagged）。フラグの付いた吹き出し（unflag）を長押しすると「フラグを外す」を出す（-menu-unflag）。Esc で閉じる。
 */
async function flagChecks(page, scene) {
  const wrong = [];
  // 場面の flagOp は会話の番号。吹き出しの data-msg はメッセージの記録の seq なので、seq に直す（web-page.mjs の talkSeq）
  const own = scene.payloads.personas.find((p) => p.id === (scene.scope ?? "den"))?.events ?? [];
  const seqOf = (id) => talkSeq(scene.payloads.messages.find((m) => m.id === id), own);
  const flag = seqOf(scene.flagOp.flag), unflag = seqOf(scene.flagOp.unflag), last = seqOf(scene.flagOp.last), flagged = scene.flagOp.flagged.map(seqOf);
  const look = () => page.evaluate(() => {
    const colorOf = window.__color;
    const menu = document.getElementById("flagMenu");
    const marks = [...document.querySelectorAll("#flow .msg")].filter((li) => li.querySelector(".bmark")).map((li) => {
      const b = li.querySelector(".bub").getBoundingClientRect(), k = li.querySelector(".bmark"), r = k.getBoundingClientRect(), s = getComputedStyle(k);
      const sent = li.classList.contains("sent");
      return {
        id: Number(li.querySelector(".bub").dataset.msg),
        ok: s.color === colorOf("--accent") && Math.round(r.width) === 14 && (sent ? r.right <= b.left : r.left >= b.right) && r.bottom <= b.bottom && k.getAttribute("aria-label") === "要約のフラグ",
      };
    });
    let m = null;
    if (menu) {
      const li = menu.closest(".msg"), b = li.querySelector(".bub").getBoundingClientRect(), r = menu.getBoundingClientRect(), items = [...menu.querySelectorAll("[role=menuitem]")];
      const sent = li.classList.contains("sent");
      const flow = document.getElementById("flow").getBoundingClientRect();
      // 下のタブのバー（1 列）に重ならない
      const band = document.querySelector('.tablist[role="tablist"]')?.getBoundingClientRect();
      m = {
        id: Number(li.querySelector(".bub").dataset.msg),
        items: items.map((i) => i.textContent.trim()),
        under: r.top - b.bottom >= 2 && r.top - b.bottom <= 10,
        edge: Math.abs(sent ? r.right - b.right : r.left - b.left) < 1,
        shown: r.top >= flow.top && r.bottom <= flow.bottom && (!band || r.bottom <= band.top),
      };
    }
    return { marks, menu: m, buttons: document.querySelectorAll("#flow .bflag").length, zoom: !!document.querySelector("#zoomScroll .ztl") };
  });
  // bottom なら、流れの一番下までスクロールしてから押す（一番下の吹き出しのメニューが、下のタブのバーの上に見えるか）
  const hold = async (id, bottom = false) => {
    if (bottom) await page.$eval("#flow", (el) => { el.scrollTop = el.scrollHeight; });
    else await page.$eval(`#flow .bub[data-msg="${id}"]`, (el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(100);
    const r = await page.$eval(`#flow .bub[data-msg="${id}"]`, (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    await touchHold(page, r.x, r.y, 700);
    await page.waitForTimeout(250);
  };
  const markWrong = (s, ids) => {
    if (s.buttons) wrong.push("吹き出しの横に印のボタンが残っている");
    if (s.marks.map((k) => k.id).sort().join() !== [...ids].sort().join()) wrong.push(`旗を出す吹き出しが違う: ${s.marks.map((k) => k.id).join()}（${ids.join()}）`);
    for (const k of s.marks) if (!k.ok) wrong.push(`吹き出し ${k.id} の旗が、外側の --accent の 14px でない`);
  };
  const menuWrong = (s, id, text) => {
    if (!s.menu || s.menu.id !== id) { wrong.push(`吹き出し ${id} を長押ししても、メニューを出さない: ${JSON.stringify(s.menu)}`); return; }
    if (s.menu.items.join() !== text) wrong.push(`メニューの項目が「${text}」でない: ${s.menu.items.join()}`);
    if (!s.menu.under || !s.menu.edge) wrong.push(`メニューが吹き出しの下に端を揃えて出ていない: ${JSON.stringify(s.menu)}`);
    if (!s.menu.shown) wrong.push("メニューが流れの見えている所に収まっていない");
    if (s.zoom) wrong.push("長押しで詳細を開いた");
  };
  markWrong(await look(), flagged);
  await hold(flag);
  menuWrong(await look(), flag, "要約がおかしい");
  await shoot(page, scene, "menu-flag");
  await page.click("#flagMenu [data-flag-set]");
  await page.waitForTimeout(400);
  const after = await look();
  if (after.menu) wrong.push("選んでもメニューが閉じない");
  markWrong(after, [...flagged, flag]);
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "flag_digest").map((c) => c.input));
  if (JSON.stringify(calls) !== JSON.stringify([{ message: flag, flagged: true }])) wrong.push(`flag_digest の引数が違う: ${JSON.stringify(calls)}`);
  await shoot(page, scene, "flagged");
  await hold(unflag);
  menuWrong(await look(), unflag, "フラグを外す");
  await shoot(page, scene, "menu-unflag");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  if ((await look()).menu) wrong.push("Esc でメニューが閉じない");
  await hold(last, true);
  menuWrong(await look(), last, "フラグを外す");
  await shoot(page, scene, "menu-last");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  return wrong;
}

/** 詳細のシートが開いて、読み終えるのを待つ。 */
async function zoomReady(page) {
  await page.waitForSelector("#zoomScroll .ztl");
  await page.waitForTimeout(400);
}

/**
 * 1 列で、詳細から「ログ」のタブで一覧に戻る。戻ったら true（流れを出し、詳細のペインを出さない）。ペインを並べる幅では何もせず true。
 */
async function backToLog(page) {
  if (!(await page.$("#statusbar #tab-log"))) return true;
  await page.click("#tab-log");
  await page.waitForTimeout(350);
  return page.evaluate(() => !!document.getElementById("flow") && !document.getElementById("zoomScroll"));
}

/**
 * 詳細のタイムライン（scene.zoom）。ログの行を押すと押した記録を中心に開き、吹き出しを押すとそのメッセージを中心に開く。
 * 1 列ではその場でログを詳細に替えて開き、ペインを並べる幅では詳細の列に開く。シートは使わない。
 * ペインの形、1 件の形（時刻、見出し、フィールド、そのほか）、ブランチのバー、日付の区切り、長いフィールドの切り方、ログへの戻り方を確かめ、開いた画面を撮る。違う点を返す。
 */
async function zoomChecks(page, scene) {
  const wrong = [];
  const z = scene.zoom;
  // ログの行は、↗ だけがリンクで、ほかの所は詳細を開くボタン
  const row = await page.evaluate((seq) => {
    const btn = document.querySelector(`#flow .stream > .ev [data-zoom="${seq}"]`);
    // 文の中の番号のリンク（.tlref。#667）は数えない
    const links = [...document.querySelectorAll("#flow .stream > .ev.link")].map((li) => ({ a: li.querySelectorAll("a:not(.tlref)").length, ext: !!li.querySelector("a.ext svg"), open: li.querySelector(".evopen")?.tagName }));
    return { btn: btn?.tagName ?? null, links };
  }, z.row);
  if (row.btn !== "BUTTON") wrong.push(`出来事の行が詳細を開くボタンでない: ${row.btn}`);
  if (!row.links.length || row.links.some((l) => l.a !== 1 || !l.ext || l.open !== "BUTTON")) wrong.push(`リンクのある行で、↗ だけがリンクになっていない: ${JSON.stringify(row.links)}`);
  // 段の会話の相手の名前を押したときの地が切れない（#667）。押した形を撮る
  const width = page.viewportSize().width;
  const pressLog = await pressedName(page, "#flow .sep a.bwho.tlp", `${OUT}/${scene.name}-${width}-press-log.png`);
  if (pressLog) wrong.push(`ログの段の名前を押したときの地: ${pressLog}`);
  // 流れの中の項目は見出しの下に隠れていることがあるので、要素を押す
  const press = (sel) => page.$eval(sel, (el) => el.click());
  await press(`#flow [data-zoom="${z.row}"]`);
  await zoomReady(page);
  const s = await page.evaluate(() => {
    const colorOf = window.__color;
    const css = (el) => getComputedStyle(el);
    const scroll = document.getElementById("zoomScroll");
    const pane = scroll.closest(".zcol");
    const sr = scroll.getBoundingClientRect();
    const band = document.getElementById("bhead").getBoundingClientRect();
    // 1 列では、詳細はログの組のペイン（下のタブは「ログ」のまま、流れと入れ替わる）
    const tab = document.querySelector("#statusbar #tab-log");
    const lis = [...document.querySelectorAll("#zoomScroll .ztl > li")];
    const items = lis.filter((li) => li.classList.contains("zi"));
    const bySeq = (seq) => items.find((li) => li.dataset.seq === String(seq));
    const sel = items.filter((li) => li.classList.contains("sel"));
    const selLine = sel[0] ? getComputedStyle(sel[0], "::before") : null;
    const left = (el) => el.getBoundingClientRect().left + parseFloat(css(el).paddingLeft);
    const blocks = [...document.querySelectorAll("#zoomScroll .zblk")];
    const probe = document.createElement("span");
    probe.style.color = "var(--crit-code)";
    document.body.append(probe);
    const critCode = css(probe).color;
    probe.remove();
    return {
      // 見出しのバーのすぐ下から画面の下端まで。1 列では詳細のタブを選んでいる
      pane: Math.abs(sr.top - band.bottom) < 1 && Math.round(sr.bottom) === innerHeight && !document.getElementById("zoomSheet") && !document.querySelector(".zback, #zoomClose"),
      tab: tab ? tab.getAttribute("aria-selected") === "true" && !document.getElementById("flow") : !!pane.closest(".wcols"),
      heads: [...pane.querySelectorAll("h1, h2, h3")].length,
      inert: !document.querySelector(".layout").inert && css(document.documentElement).overflowY === "hidden",
      sel: sel.map((li) => li.dataset.seq),
      selLine: selLine ? { w: selLine.width, bg: selLine.backgroundColor === colorOf("--accent"), top: selLine.top, bottom: selLine.bottom } : null,
      centered: sel[0] ? Math.abs(sel[0].getBoundingClientRect().top + sel[0].offsetHeight / 2 - (scroll.getBoundingClientRect().top + scroll.clientHeight / 2)) : null,
      canCenter: sel[0] ? sel[0].offsetTop + sel[0].offsetHeight / 2 - scroll.clientHeight / 2 >= 0 && sel[0].offsetTop + sel[0].offsetHeight / 2 + scroll.clientHeight / 2 <= scroll.scrollHeight : false,
      titles: items.map((li) => li.querySelector(".zhd").textContent.trim()),
      times: items.map((li) => li.querySelector(".ztime")).every((t) => /^\d+:\d\d$/.test(t.textContent) && css(t).fontSize === "12.5px" && css(t).color === colorOf("--muted")),
      headLook: items.every((li) => css(li.querySelector(".zhd")).fontSize === "15px") && items.filter((li) => li.querySelector(".zhd .ics svg")).every((li) => Math.round(li.querySelector(".zhd .ics svg").getBoundingClientRect().width) === 15),
      danger: items.filter((li) => li.classList.contains("danger")).map((li) => { const t = css(li.querySelector(".zttl")); return t.color === colorOf("--crit") && Number(t.fontWeight) >= 600; }),
      // den のリポジトリの issue の ↗（#112 の issue #205）は表示中の人格のイシューの詳細（コンソールの中で開く。#667）、ほかは新しいタブ
      ext: items.filter((li) => li.querySelector(".zext")).map((li) => { const a = li.querySelector("a.zext"); const inDen = a.getAttribute("href").startsWith("/p/"); return { seq: li.dataset.seq, inDen, ok: (inDen ? !a.target : a.target === "_blank" && a.rel === "noopener") && Math.round(a.querySelector("svg").getBoundingClientRect().width) === 14 && css(a).color === colorOf("--muted") }; }),
      lines: items.map((li) => ({ seq: li.dataset.seq, line: css(li).borderTopWidth === "1px" && css(li).borderTopColor === colorOf("--line"), full: Math.abs(li.getBoundingClientRect().left - sr.left) < 1 && Math.abs(li.getBoundingClientRect().right - sr.right) < 1, prev: li.previousElementSibling?.className ?? null })),
      bands: lis.filter((li) => li.classList.contains("zbr")).map((li) => ({ text: li.textContent.trim(), h: Math.round(li.getBoundingClientRect().height), bg: css(li).backgroundColor === colorOf("--line"), font: css(li).fontSize, next: css(li.nextElementSibling).borderTopWidth })),
      days: lis.filter((li) => li.classList.contains("zday")).map((li) => ({ text: li.textContent.trim(), font: css(li).fontSize, center: css(li).textAlign === "center" })),
      code: blocks.filter((b) => b.classList.contains("code")).map((b) => {
        const r = b.getBoundingClientRect();
        const inner = b.querySelector(".zin");
        const li = b.closest("li");
        return {
          seq: li.dataset.seq, full: Math.abs(r.left - sr.left) < 1 && Math.abs(r.right - sr.right) < 1, mono: css(inner).fontFamily === window.__mono() && css(inner).fontSize === "12.5px",
          bg: css(inner).backgroundColor, crit: b.classList.contains("crit"), bare: css(inner).borderTopWidth === "0px" && css(inner).borderTopLeftRadius === "0px",
          align: Math.abs(left(inner) - left(li.querySelector(".zhd"))) < 1,
        };
      }),
      bodies: blocks.filter((b) => b.classList.contains("body")).map((b) => {
        const inner = b.querySelector(".zin");
        const li = b.closest("li");
        return { seq: li.dataset.seq, look: css(inner).fontSize === "14px" && css(inner).whiteSpace === "pre-wrap" && css(inner).backgroundColor === colorOf("--surface"), align: Math.abs(left(inner) - left(li.querySelector(".zhd"))) < 1, last: !b.nextElementSibling ? Math.round(li.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom) : null };
      }),
      why: [...document.querySelectorAll("#zoomScroll .zwhy")].map((w) => ({ text: w.textContent, look: css(w).backgroundColor === colorOf("--warn-soft") && css(w).color === colorOf("--warn") && css(w).borderTopLeftRadius === "10px" })),
      meta: items.filter((li) => li.querySelector(".zmeta")).map((li) => [li.dataset.seq, li.querySelector(".zmeta").textContent, css(li.querySelector(".zmeta")).fontSize, css(li.querySelector(".zmeta")).color === colorOf("--muted"), [...li.querySelectorAll(".zmeta code")].every((c) => css(c).fontFamily === window.__mono())]),
      talk: items.filter((li) => li.querySelector(".ztalk")).map((li) => ({ seq: li.dataset.seq, rep: !!li.querySelector(".zrep svg"), repW: li.querySelector(".zrep svg") ? Math.round(li.querySelector(".zrep svg").getBoundingClientRect().width) : null, ics: !!li.querySelector(".ics"), miss: li.querySelector(".zmiss") ? [li.querySelector(".zmiss").textContent, css(li.querySelector(".zmiss")).fontSize, css(li.querySelector(".zmiss")).color === colorOf("--warn")] : null })),
      critCode,
    };
  });
  if (!s.pane) wrong.push("詳細が見出しの帯の下から画面の下端までの面でない（シートか閉じるボタンがある）");
  if (!s.tab) wrong.push("1 列で詳細のタブに替えていないか、面を並べる幅で詳細の列に開いていない");
  if (s.heads) wrong.push("詳細に題の段がある");
  if (!s.inert) wrong.push("詳細を開いている間に後ろを押せないか、ページがスクロールする");
  if (s.sel.join() !== String(z.row)) wrong.push(`押した項目の印が違う: ${s.sel.join()}`);
  if (!s.selLine || s.selLine.w !== "3px" || !s.selLine.bg || s.selLine.top !== "0px" || s.selLine.bottom !== "0px") wrong.push(`押した項目の左端の線が --accent の 3px で上から下までない: ${JSON.stringify(s.selLine)}`);
  if (s.canCenter && s.centered > 2) wrong.push(`押した項目がシートの真ん中にない: ${s.centered}`);
  if (s.titles.includes("PR #200 がマージされた")) wrong.push("自分のマージと並ぶ「マージされた」を出している");
  if (!s.titles.includes("docs.anthropic.com/en/docs/claude-code/hooks") || !s.titles.includes("「git-bug github bridge import issues edit history」")) wrong.push(`web の見出しから文の結びを外していない: ${s.titles.join(" | ")}`);
  if (!s.titles.includes("🦊den/調査担当") || !s.titles.some((t) => /^💻#143 - 盤の札届かず$/.test(t))) wrong.push(`会話の見出しが相手の絵文字と名前だけでない: ${s.titles.join(" | ")}`);
  if (!s.times) wrong.push("時刻が 12.5px の --muted の「9:52」の形でない");
  if (!s.headLook) wrong.push("見出しが 15px、アイコンが 15px でない");
  if (!s.danger.length || !s.danger.every(Boolean)) wrong.push("danger の見出しが --crit の太字でない");
  if (s.ext.map((x) => x.seq).join() !== "102,108,112" || !s.ext.every((x) => x.ok) || s.ext.map((x) => x.inDen).join() !== "false,false,true") wrong.push(`リンクのある出来事の右端に 14px の --muted の ↗ がない: ${JSON.stringify(s.ext)}`);
  const lineless = s.lines.filter((l) => !l.line).map((l) => l.seq);
  if (s.lines.some((l) => !l.full)) wrong.push("項目がシートの左右の端まで届いていない");
  for (const l of s.lines) {
    const after = l.prev && /zbr|zday/.test(l.prev);
    if (l.prev && !after && !l.line) wrong.push(`項目 ${l.seq} の上に区切りの線がない`);
    if (after && l.line) wrong.push(`帯か日付の区切りのすぐ下の項目 ${l.seq} に線がある`);
  }
  void lineless;
  const bands = s.bands.map((b) => b.text);
  if (bands.join() !== "fix/198 に切り替え,detached HEAD に切り替え") wrong.push(`ブランチの帯が違う: ${bands.join()}`);
  if (s.bands.some((b) => b.h !== 18 || !b.bg || b.font !== "11px" || b.next !== "0px")) wrong.push(`ブランチの帯が高さ 18px・--line の地・11px でないか、すぐ下に線がある: ${JSON.stringify(s.bands)}`);
  // 昨日から今日にまたがる（夜中の撮影では一昨日からになり、区切りが 2 つになる）
  if (!s.days.length || s.days.at(-1).text !== "今日" || s.days.some((d) => d.font !== "12px" || !d.center)) wrong.push(`日付の区切りが違う: ${JSON.stringify(s.days)}`);
  const code = Object.fromEntries(s.code.map((c) => [c.seq, c]));
  for (const seq of ["106", "107", "108", "112"]) if (!code[seq]) wrong.push(`コマンドの欄がない: ${seq}`);
  if (s.code.some((c) => !c.full || !c.mono || !c.bare || !c.align)) wrong.push(`コード欄が全幅・等幅 12.5px・線なし・字の左端を見出しに揃える、になっていない: ${JSON.stringify(s.code)}`);
  if (code["107"] && (!code["107"].crit || code["107"].bg !== s.critCode)) wrong.push("権限を越えるコマンドの欄が薄い赤でない");
  if (s.code.filter((c) => c.seq !== "107").some((c) => c.crit)) wrong.push("権限を越えるコマンドのほかの欄が薄い赤になっている");
  if (s.bodies.map((b) => b.seq).join() !== "104,105,111" || s.bodies.some((b) => !b.look || !b.align || b.last !== 0)) wrong.push(`会話の本文が 14px・改行そのまま・--surface・全幅で、下に余白なしでない: ${JSON.stringify(s.bodies)}`);
  if (s.why.map((w) => w.text).join() !== "Merge Without Review" || !s.why.every((w) => w.look)) wrong.push(`止められた操作の理由が --warn-soft の枠で出ていない: ${JSON.stringify(s.why)}`);
  const meta = Object.fromEntries(s.meta.map(([seq, text, size, muted, mono]) => [seq, { text, ok: size === "12.5px" && muted && mono }]));
  if (meta["107"]?.text !== "Bash · 「jq を入れる」") wrong.push(`そのほかの行が違う: ${meta["107"]?.text}`);
  if (meta["113"]?.text !== "Edit · /etc/hosts") wrong.push(`止められた操作のそのほかに failed を出している、またはパスがない: ${meta["113"]?.text}`);
  if (meta["106"]?.text !== "Bash") wrong.push(`止められた操作のそのほかが違う: ${meta["106"]?.text}`);
  if (!Object.values(meta).every((m) => m.ok)) wrong.push("そのほかの行が 12.5px の --muted で、パスが等幅でない");
  const talk = Object.fromEntries(s.talk.map((t) => [t.seq, t]));
  if (talk["104"]?.rep || !talk["105"]?.rep || talk["105"]?.repW !== 16 || s.talk.some((t) => t.ics)) wrong.push(`会話の見出しが、送ったものだけ 16px の返信の矢印・吹き出しのアイコンなし、でない: ${JSON.stringify(s.talk)}`);
  if (JSON.stringify(talk["111"]?.miss) !== JSON.stringify(["届かず", "12.5px", true])) wrong.push(`届かなかったものに 12.5px の --warn で「届かず」がない: ${JSON.stringify(talk["111"]?.miss)}`);
  await shoot(page, scene, "zoom");
  // 長いコマンドは 8 行で切り、下端のボタンかフィールドを押すと全文を開く。もう一度押すと閉じる
  const blk = `#zoomScroll li[data-seq="${z.long}"] .zblk.code`;
  const clamp = () => page.$eval(blk, (b) => {
    const inner = b.querySelector(".zin");
    const btn = b.querySelector(".zmore");
    const br = btn.getBoundingClientRect(), r = b.getBoundingClientRect();
    const meta = b.nextElementSibling?.classList.contains("zmeta") ? b.nextElementSibling.getBoundingClientRect() : null;
    return { metaGap: meta ? Math.round(meta.top - r.bottom) : null, over: !!b.dataset.over, open: b.classList.contains("open"), h: inner.clientHeight, full: inner.scrollHeight, btn: getComputedStyle(btn).display !== "none", size: Math.round(br.width), label: btn.getAttribute("aria-label"), straddle: br.top < r.bottom && br.bottom > r.bottom, fade: getComputedStyle(b, "::after").height };
  });
  await page.$eval(blk, (b) => b.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(100);
  const c0 = await clamp();
  if (!c0.over || c0.open || c0.h >= c0.full || !c0.btn || c0.size !== 28 || c0.label !== "全文表示" || !c0.straddle || c0.fade !== "40px") wrong.push(`長いコマンドを 8 行で切り、下端をまたぐ 28px の「全文表示」のボタンと 40px の薄くなる所を出す、になっていない: ${JSON.stringify(c0)}`);
  // ボタンの付くフィールドの下に続くそのほかの行は、フィールドから 18px 以上あける（ボタンが字にかからない）
  if (c0.metaGap === null || c0.metaGap < 18) wrong.push(`全文表示のボタンの付く欄とその下の行の間が 18px 未満: ${c0.metaGap}`);
  await shoot(page, scene, "zoom-long");
  await page.click(`${blk} .zmore`);
  await page.waitForTimeout(100);
  const c1 = await clamp();
  if (!c1.open || c1.h < c1.full || c1.btn) wrong.push(`ボタンを押しても全文を開かないか、ボタンが残る: ${JSON.stringify(c1)}`);
  await page.click(`${blk} .zin`);
  await page.waitForTimeout(100);
  if ((await clamp()).open) wrong.push("もう一度押しても閉じない");
  await page.click(`${blk} .zin`);
  await page.waitForTimeout(100);
  if (!(await clamp()).open) wrong.push("欄を押しても全文を開かない");
  // Esc では詳細を捨てない（ペインなので閉じない）
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  if (!(await page.$("#zoomScroll .zi.sel"))) wrong.push("Esc で詳細の押した項目を捨てた");
  // 1 列では、ログのタブに戻る
  if (!(await backToLog(page))) wrong.push("ログのタブに戻れない");
  // 吹き出しを押すと、そのメッセージを中心にして本文を出す（吹き出しの data-msg はメッセージの記録の seq）
  await press(`#flow .bub[data-msg="${z.bubbleSeq}"]`);
  await zoomReady(page);
  const b = await page.evaluate(() => ({ sel: [...document.querySelectorAll("#zoomScroll .zi.sel")].map((li) => li.dataset.seq), body: document.querySelector("#zoomScroll .zi.sel .zblk.body .zin")?.textContent ?? null }));
  if (b.sel.join() !== String(z.bubbleSeq) || !b.body?.includes("\n")) wrong.push(`吹き出しを押して、そのメッセージを中心に本文を出していない: ${JSON.stringify(b)}`);
  await shoot(page, scene, "zoom-talk");
  // 会話の見出しの相手の名前を押したときの地が切れない（#667）。押した形を撮る
  const pressZoom = await pressedName(page, "#zoomScroll .zi.sel a.zwho.tlp", `${OUT}/${scene.name}-${width}-press-detail.png`);
  if (pressZoom) wrong.push(`詳細の会話の相手の名前を押したときの地: ${pressZoom}`);
  if (!(await backToLog(page))) wrong.push("吹き出しから開いた詳細から、ログのタブに戻れない");
  return wrong;
}

/**
 * 詳細のタイムラインのツールの主な入力（input）と、PR・issue のタイトル（title）（scene.zoomInput）。
 * 入力はコマンドと同じフィールド（全幅・等幅 12.5px・--surface・字の左端を見出しに揃える）に、止められた操作では理由の枠の下に出し、長ければ 8 行で切る。
 * github・pr のタイトルは見出しのすぐ下に 14px の --fg で 2 行まで出し、字の左端を見出しの字に揃える。タイトルのない記録には出さない。違う点を返す。
 */
async function zoomInputChecks(page, scene, width) {
  const wrong = [];
  const z = scene.zoomInput;
  // 長い入力が 8 行を超えるのは幅 360px のときだけ（広い幅では切らずに出す）
  const narrow = width === WIDTHS[0];
  await page.$eval(`#flow [data-zoom="${z.row}"]`, (el) => el.click());
  await zoomReady(page);
  const s = await page.evaluate((z) => {
    const colorOf = window.__color;
    const css = (el) => getComputedStyle(el);
    const sr = document.getElementById("zoomScroll").getBoundingClientRect();
    const li = (seq) => document.querySelector(`#zoomScroll .ztl > li.zi[data-seq="${seq}"]`);
    const left = (el) => el.getBoundingClientRect().left + parseFloat(css(el).paddingLeft);
    const block = (seq) => {
      const item = li(seq);
      const b = item?.querySelector(".zblk.code");
      if (!b) return null;
      const inner = b.querySelector(".zin");
      const r = b.getBoundingClientRect();
      return {
        text: inner.textContent, over: !!b.dataset.over, full: Math.abs(r.left - sr.left) < 1 && Math.abs(r.right - sr.right) < 1,
        look: css(inner).fontFamily === window.__mono() && css(inner).fontSize === "12.5px" && css(inner).backgroundColor === colorOf("--surface"),
        align: Math.abs(left(inner) - left(item.querySelector(".zhd"))) < 1,
        afterWhy: b.previousElementSibling?.classList.contains("zwhy") ?? false,
        meta: item.querySelector(".zmeta")?.textContent ?? null,
      };
    };
    const title = (seq) => {
      const item = li(seq);
      const sub = item?.querySelector(".zhd .zsub");
      if (!sub) return null;
      const head = item.querySelector(".zhd .zttl");
      const lh = parseFloat(css(sub).lineHeight);
      return {
        text: sub.textContent, look: css(sub).fontSize === "14px" && css(sub).color === colorOf("--fg"),
        align: Math.abs(sub.getBoundingClientRect().left - head.getBoundingClientRect().left) < 1,
        below: Math.round(sub.getBoundingClientRect().top - head.getBoundingClientRect().bottom),
        lines: Math.round(sub.getBoundingClientRect().height / lh), clipped: sub.scrollHeight > sub.clientHeight + 1,
      };
    };
    return {
      blocks: Object.fromEntries([...z.short, z.long].map((seq) => [seq, block(seq)])),
      titles: Object.fromEntries(Object.keys(z.titled).map((seq) => [seq, title(seq)])),
      untitled: !!li(z.untitled)?.querySelector(".zsub"),
      untitledCode: !!li(z.untitled)?.querySelector(".zblk.code"),
    };
  }, z);
  for (const seq of [...z.short, z.long]) {
    const b = s.blocks[seq];
    if (!b) { wrong.push(`入力の欄がない: ${seq}`); continue; }
    if (!b.full || !b.look || !b.align) wrong.push(`入力の欄が全幅・等幅 12.5px・--surface・字の左端を見出しに揃える、になっていない: ${seq} ${JSON.stringify(b)}`);
  }
  for (const seq of z.short) if (s.blocks[seq]?.over) wrong.push(`短い入力を切っている: ${seq}`);
  if (s.blocks[z.long] && s.blocks[z.long].over !== narrow) wrong.push(narrow ? "長い入力を 8 行で切っていない" : "8 行に収まる入力を切っている");
  if (s.blocks[z.row] && (!s.blocks[z.row].afterWhy || s.blocks[z.row].text !== "den issues 90,91")) wrong.push(`止められた操作の入力が理由の枠の下にない: ${JSON.stringify(s.blocks[z.row])}`);
  if (s.blocks[z.row]?.meta !== "mcp__plugin_den_den__set_merge") wrong.push(`入力のある出来事のそのほかの行がツールの名前でない: ${s.blocks[z.row]?.meta}`);
  for (const [seq, clipped] of Object.entries(z.titled)) {
    const t = s.titles[seq];
    if (!t) { wrong.push(`題がない: ${seq}`); continue; }
    if (!t.look || !t.align || t.below < 0 || t.below > 2) wrong.push(`題が見出しのすぐ下の 14px の --fg で、字の左端を見出しの字に揃えていない: ${seq} ${JSON.stringify(t)}`);
    if (clipped ? !(t.clipped && t.lines === 2) : t.clipped) wrong.push(`長い題を 2 行で切る、になっていない: ${seq} ${JSON.stringify(t)}`);
  }
  if (s.untitled) wrong.push("題のない出来事に題の行を出している");
  if (!s.untitledCode) wrong.push("題のない出来事のコマンドの欄がない");
  await shoot(page, scene, "zoom-input");
  // 長い入力のフィールドを見せて撮り、フィールドを押すと全文を開く
  const blk = `#zoomScroll li[data-seq="${z.long}"] .zblk.code`;
  await page.$eval(blk, (b) => b.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(100);
  await shoot(page, scene, "zoom-input-long");
  if (narrow) {
    await page.click(`${blk} .zin`);
    await page.waitForTimeout(100);
    const open = await page.$eval(blk, (b) => b.classList.contains("open") && b.querySelector(".zin").clientHeight >= b.querySelector(".zin").scrollHeight);
    if (!open) wrong.push("長い入力の欄を押しても全文を開かない");
  }
  if (!(await backToLog(page))) wrong.push("ログのタブに戻れない");
  return wrong;
}

/**
 * 詳細のタイムラインの、記録した指摘のフィールド（scene.zoomFindings）。コマンドのフィールドと同じ全幅の --surface のフィールドに、本文の書体の 14px で 1 件 1 行、記号の順に出す。
 * 記号は .frf（「#570-」に続く記号の字を太字）、要約の左端はどの行も揃える（折り返しも要約の頭に揃う）。5 件以下は切らず、6 件以上は 5 件まで出して下を薄くし、全文表示のボタンで全件を開く。
 * 指摘なしの回はフィールドを出さない。フィールドの下の段はツールの名前。違う点を返す。
 */
async function zoomFindingsChecks(page, scene) {
  const wrong = [];
  const z = scene.zoomFindings;
  await page.$eval(`#flow [data-zoom="${z.row}"]`, (el) => el.click());
  await zoomReady(page);
  const read = () =>
    page.evaluate((z) => {
      const colorOf = window.__color;
      const css = (el) => getComputedStyle(el);
      const sr = document.getElementById("zoomScroll").getBoundingClientRect();
      const left = (el) => el.getBoundingClientRect().left + parseFloat(css(el).paddingLeft);
      const block = (seq) => {
        const item = document.querySelector(`#zoomScroll .ztl > li.zi[data-seq="${seq}"]`);
        const b = item?.querySelector(".zblk.findings");
        if (!item) return { missing: true };
        if (!b) return { none: true, meta: item.querySelector(".zmeta")?.textContent ?? null, blocks: item.querySelectorAll(".zblk").length };
        const inner = b.querySelector(".zin");
        const r = b.getBoundingClientRect();
        const rows = [...b.querySelectorAll(".zfd > li")];
        const sums = rows.map((li) => li.querySelector(".zfs"));
        const refs = rows.map((li) => li.querySelector(".frf"));
        return {
          refs: refs.map((f) => f.textContent),
          bold: refs.every((f) => f.querySelector("b") && /^[a-z]+$/.test(f.querySelector("b").textContent)),
          sumLeft: [...new Set(sums.map((s) => Math.round(s.getBoundingClientRect().left)))].length === 1,
          wraps: sums.some((s) => s.getBoundingClientRect().height > parseFloat(css(s).lineHeight) * 1.5),
          look: Math.abs(r.left - sr.left) < 1 && Math.abs(r.right - sr.right) < 1 && css(inner).fontSize === "14px" && css(inner).fontFamily !== window.__mono() && css(inner).backgroundColor === colorOf("--surface"),
          align: Math.abs(left(inner) - left(item.querySelector(".zhd"))) < 1,
          over: !!b.dataset.over, open: b.classList.contains("open"), more: !!b.querySelector(".zmore") && css(b.querySelector(".zmore")).display !== "none",
          meta: item.querySelector(".zmeta")?.textContent ?? null,
          extra: !!item.querySelector(".zcopy, .zexplain, .zblk.code, .fst, .fmk"),
        };
      };
      return { three: block(z.three), none: block(z.none), ten: block(z.ten) };
    }, z);
  const s = await read();
  const check = (name, b, n, over) => {
    if (!b || b.missing || b.none) { wrong.push(`${name}: 指摘の欄がない`); return; }
    if (b.refs.length !== n) wrong.push(`${name}: ${n} 件でない（${b.refs.length} 件）`);
    if (!b.bold || !b.sumLeft || !b.look || !b.align) wrong.push(`${name}: 記号を太字・要約の左端を揃える・全幅の --surface に本文の書体の 14px・字の左端を見出しに揃える、になっていない ${JSON.stringify(b)}`);
    if (b.over !== over || b.more !== over) wrong.push(`${name}: ${over ? "切って全文表示のボタンを置く" : "切らない"}、になっていない ${JSON.stringify(b)}`);
    if (b.extra) wrong.push(`${name}: 状態の印・札・コピー・解説・input の欄を出している`);
    if (b.meta !== "mcp__plugin_den_den__record_findings") wrong.push(`${name}: 欄の下の段がツールの名前でない: ${b.meta}`);
  };
  check("3 件", s.three, 3, false);
  check("10 件", s.ten, 5, true);
  if (s.three?.refs && s.three.refs.join() !== "#570-a,#570-b,#570-c") wrong.push(`記号の順でない: ${s.three.refs}`);
  if (!s.none?.none || s.none.blocks !== 0 || s.none.meta !== "mcp__plugin_den_den__record_findings") wrong.push(`指摘なしの回に欄を出している、または下の段がツールの名前でない: ${JSON.stringify(s.none)}`);
  await shoot(page, scene, "zoom-findings");
  // 10 件の回を見せて撮り（切った形）、全文表示のボタンを押して全件を開いて撮る
  const ten = `#zoomScroll li[data-seq="${z.ten}"] .zblk.findings`;
  await page.$eval(ten, (b) => b.closest("li").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(100);
  await shoot(page, scene, "zoom-findings-ten");
  await page.click(`${ten} .zmore`);
  await page.waitForTimeout(100);
  await page.$eval(ten, (b) => b.closest("li").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(100);
  const opened = (await read()).ten;
  if (opened.refs?.length !== 10 || !opened.open || opened.more) wrong.push(`全文表示で 10 件を開かない: ${JSON.stringify(opened)}`);
  if (opened.refs && opened.refs.join() !== "#572-a,#572-b,#572-c,#572-d,#572-e,#572-f,#572-g,#572-h,#572-i,#572-j") wrong.push(`開いた 10 件が記号の順でない: ${opened.refs}`);
  await shoot(page, scene, "zoom-findings-ten-open");
  if (!(await backToLog(page))) wrong.push("ログのタブに戻れない");
  return wrong;
}

/** 流れを上へ戻す。scroll イベントの後の描き直しを待つ。 */
async function flowUp(page, px) {
  await page.$eval("#flow", (el, d) => { el.scrollTop -= d; }, px);
  await page.waitForTimeout(80);
}

/**
 * 見出しのバーの下で流れだけをスクロールさせるかを確かめる。上へ戻してもバーは動かず、畳む形はない。上へ戻した画面を撮る（-up）。
 * 画面 1 つ分より上まで戻すと、ログのタブが下向きの矢印になり、押すと一番下へ移る。違う点を返す。
 */
async function scrollChecks(page, scene) {
  const wrong = [];
  wrong.push(...(await paneChecks(page, "flow")));
  // 一番下では、最新の行がフッターの上に収まる
  const foot = await page.evaluate(() => {
    const flow = document.getElementById("flow");
    const last = flow.querySelector(".stream > li:last-child").getBoundingClientRect();
    const sb = document.getElementById("statusbar").getBoundingClientRect();
    return { last: Math.round(last.bottom), bar: Math.round(sb.top), dist: Math.round(flow.scrollHeight - flow.scrollTop - flow.clientHeight) };
  });
  if (foot.dist >= 2 || foot.last > foot.bar) wrong.push(`一番下で最新の行がフッターに隠れる: ${JSON.stringify(foot)}`);
  const band = () => page.evaluate(() => {
    const b = document.getElementById("bhead").getBoundingClientRect();
    return { top: b.top, h: b.height, old: !!document.querySelector("#loghead, .mini, .phead") };
  });
  const b0 = await band();
  const st0 = await page.$eval("#flow", (el) => el.scrollTop);
  await flowUp(page, 120);
  const b1 = await band();
  if (b1.old) wrong.push("見出しのカードか畳んだ行が残っている");
  if (b1.top !== b0.top || b1.h !== b0.h) wrong.push(`上へ戻すと見出しの帯が動く: ${JSON.stringify([b0, b1])}`);
  const st1 = await page.$eval("#flow", (el) => el.scrollTop);
  if (Math.abs(st1 - (st0 - 120)) > 1) wrong.push(`上へ戻すと流れの scrollTop が勝手に変わる: ${st0} → ${st1}`);
  await shoot(page, scene, "up");
  // 画面 1 つ分より上まで戻すと、ログのタブが下向きの矢印になり、押すと一番下へ移る（流れが画面 2 つ分より長いとき）
  const tall = await page.$eval("#flow", (el) => el.scrollHeight - el.clientHeight > el.clientHeight + 2);
  await page.$eval("#flow", (el) => { el.scrollTop = 0; });
  await page.mouse.move(100, 400);
  await page.mouse.wheel(0, -10);
  await page.waitForTimeout(100);
  if (tall && !(await page.$eval("#tab-log svg", (el) => el.innerHTML.includes("M8 3v9.5")))) wrong.push("流れを上まで戻してもログのタブが下向きの矢印にならない");
  await page.click("#tab-log");
  try {
    await page.waitForFunction(() => {
      const el = document.getElementById("flow");
      return el.scrollHeight - el.scrollTop - el.clientHeight < 2;
    }, null, { timeout: 3000 });
  } catch {
    wrong.push("ログのタブを押しても一番下へ移らない");
  }
  await page.waitForTimeout(80);
  if (await page.$eval("#tab-log svg", (el) => el.innerHTML.includes("M8 3v9.5"))) wrong.push("一番下に戻ってもログのタブが矢印のまま");
  return wrong;
}

/**
 * スクロールさせる内容（#flow か #wpane）が、見出しのバーのすぐ下（通知のバーとマージ権の注意があればその下）から画面の下端まで伸び、
 * ページでなく内容だけがスクロールするか。フッターのグラデーションの濃さも測る（fadeChecks）。違う点を返す。
 */
async function paneChecks(page, paneId) {
  const g = await page.evaluate((paneId) => {
    const pane = document.getElementById(paneId);
    if (!pane) return null;
    const above = [...document.querySelectorAll("#bhead, #tabpanel > .vbanner, #tabpanel > .mstrip, #tabpanel > .wmine")].map((el) => el.getBoundingClientRect().bottom);
    const fr = pane.getBoundingClientRect();
    return {
      top: Math.round(fr.top - Math.max(...above)),
      bottom: Math.round(fr.bottom) === window.innerHeight,
      scrolls: getComputedStyle(pane).overflowY === "auto" && getComputedStyle(document.documentElement).overflowY === "hidden",
      pad: parseFloat(getComputedStyle(pane).paddingTop),
    };
  }, paneId);
  if (!g) return ["スクロールさせる中身がない"];
  const wrong = [];
  if (g.top !== 0) wrong.push(`中身が見出しの帯のすぐ下から始まらない: ${g.top}`);
  if (!g.bottom || !g.scrolls) wrong.push("ページでなく、見出しの帯の下の中身だけが画面の下端までスクロールする、になっていない");
  if (g.pad !== 0) wrong.push(`中身の上に余白が残っている: ${g.pad}`);
  wrong.push(...(await fadeChecks(page, paneId)));
  return wrong;
}
/** リンク先のある記録が、行全体のリンクになっているか。違う点を返す。 */
async function linkChecks(page, scene) {
  const wrong = [];
  const got = await page.evaluate(() => {
    const color = (v) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${v})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    const look = (li) => [...li.classList].filter((c) => ["imp", "alert", "danger"].includes(c)).join();
    const plain = (li) => document.querySelector(`#flow .stream > .ev:not(.link)${look(li) ? `.${look(li)}` : ":not(.imp):not(.alert):not(.danger)"} .evt`);
    return {
      links: [...document.querySelectorAll("#flow .stream > .ev.link")].map((li) => {
        // リンクは右端の ↗ だけ。行のほかの所は詳細を開くボタン
        const a = li.querySelector(":scope > .evrow > a.ext");
        const open = li.querySelector(":scope > .evrow > button.evopen");
        const text = li.querySelector(".evt");
        const ar = a?.getBoundingClientRect();
        const lr = li.getBoundingClientRect();
        const or = open?.getBoundingClientRect();
        const ext = li.querySelector(".ext svg");
        const er = ext?.getBoundingClientRect();
        const same = plain(li);
        return {
          text: text.textContent,
          href: a?.getAttribute("href"),
          target: a?.getAttribute("target"),
          rel: a?.getAttribute("rel"),
          // ↗ は行の右端、ボタンは行の左端から ↗ の手前まで。文とアイコンはボタンの中
          span: !!a && !!open && open.contains(li.querySelector(".ics") ?? text) && !a.contains(text) && Math.abs(or.left - (lr.left + 4)) < 1 && Math.abs(or.right - ar.left) < 1 && Math.abs(ar.right - lr.right) < 1 && ar.width >= 40 && Math.abs(ar.height - li.querySelector(".evrow").getBoundingClientRect().height) < 1,
          ext: !!ext && er.width === 13 && Math.abs(er.right - (lr.right - 4)) < 1 && getComputedStyle(ext).color === color("--muted"),
          deco: getComputedStyle(text).textDecorationLine,
          // 同じ重さのリンクでない行と同じ色
          same: !same || getComputedStyle(text).color === getComputedStyle(same).color,
        };
      }),
      surface2: color("--surface-2"),
    };
  });
  // den のリポジトリの issue の ↗ は、表示中の人格のイシューの詳細（コンソールの中で開く。#667）。一覧にない PR と push などは GitHub を新しいタブで
  const inDen = (url) => url.replace(/^https:\/\/github\.com\/example\/den\/issues\/(\d+)$/, `/p/${scene.scope}?view=issue&issue=$1`);
  const want = [...scene.links].reverse().map(([text, url]) => `${text} ${inDen(url)}`).join();
  if (got.links.map((l) => `${l.text} ${l.href}`).join() !== want) wrong.push(`リンクの行が違う: ${got.links.map((l) => `${l.text} ${l.href}`).join(", ")}`);
  for (const l of got.links) {
    if (l.href.startsWith("/p/") ? l.target !== null || l.rel !== null : l.target !== "_blank" || l.rel !== "noopener") wrong.push(`den の中のページは同じタブ、ほかは新しいタブで開かない: ${l.text}`);
    if (!l.span) wrong.push(`右端の ↗ だけがリンク（行の高さいっぱい、幅 40px 以上で行の右端まで）で、ほかの所が詳細を開くボタンになっていない: ${l.text}`);
    if (!l.ext) wrong.push(`右端に 13px の --muted の外部リンクのアイコンがない: ${l.text}`);
    if (l.deco !== "none" || !l.same) wrong.push(`リンクの文に色か下線が付いている: ${l.text}`);
  }
  // 指を乗せると行の背景を --surface-2 にする。一番下の行（最新）で確かめる
  const row = (await page.$$("#flow .stream > .ev.link .evrow")).at(-1);
  await row.hover();
  const bg = await row.evaluate((a) => getComputedStyle(a).backgroundColor);
  if (bg !== got.surface2) wrong.push(`指を乗せた行の背景が --surface-2 でない: ${bg}`);
  await moveAway(page);
  return wrong;
}

/** タグのプルダウンを、撮った後に操作して確かめる。違う点を返す。 */
async function feedOperate(page, scene) {
  const wrong = [];
  // 押すとその場で切り替わり、メニューは開いたまま。「すべて」とも「重要」とも違えば、切り替えはどちらも選ばない
  await page.click("#feedTag-talk");
  let f = await feedState(page);
  if (!f.open) wrong.push("タグを押すとメニューが閉じる");
  if (f.pressed.length) wrong.push(`個別に選んでも切り替えが選ばれている: ${f.pressed.join()}`);
  // talk の記録は会話の吹き出しが受け持つので、talk を外しても選んでも流れに出さない
  if (f.texts.some((t) => t.includes("dotfiles") && t.includes("メッセージ"))) wrong.push("talk を外すと talk の出来事が流れに出る");
  const talkOn = () => page.$eval("#feedTag-talk", (el) => el.getAttribute("aria-checked"));
  if ((await talkOn()) !== "false") wrong.push("talk を外せない");
  // talk は吹き出しの出し入れだけに効く。ほかのタグを全部選んでいれば、知らないタグだけの記録も出す
  if (!f.texts.includes("知らないタグだけの出来事")) wrong.push("talk だけを外すと、知らないタグだけの出来事が消える");
  if ((await page.evaluate(() => document.activeElement?.id)) !== "feedTag-talk") wrong.push("押した項目からフォーカスが外れる");
  await page.keyboard.press("Escape");
  f = await feedState(page);
  if (f.open || f.expanded !== "false") wrong.push("タグのメニューが Esc で閉じない");
  await page.click("#feedPick");
  await page.click("#bhead .bpn");
  if ((await feedState(page)).open) wrong.push("外を押してもタグのメニューが閉じない");
  // 絞り込みはコンソールごとに保存する
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#feedPick");
  await page.waitForSelector("#flow .stream");
  f = await feedState(page);
  if (f.pressed.length || (await talkOn()) !== "false") wrong.push("絞り込みを覚えていない");
  // 重要は den・github・important・alert・danger だけを出す。押してもメニューは開いたまま
  await page.click("#feedPick");
  await page.click("#feedMain");
  f = await feedState(page);
  if (f.pressed.join() !== "重要") wrong.push("「重要」を選べない");
  if (scene.mainFeed && f.texts.join() !== [...scene.mainFeed].reverse().join()) wrong.push(`「重要」の出来事の並びが違う: ${f.texts.join(", ")}`);
  if ((await talkOn()) !== "false") wrong.push("「重要」で talk を選んでいる");
  if (!f.open) wrong.push("「重要」を押すとメニューが閉じる");
  // すべては絞り込まない。知らないタグだけの記録も出す。talk の記録は出さない
  await page.click("#feedAll");
  f = await feedState(page);
  if (f.pressed.join() !== "すべて" || !f.texts.includes("知らないタグだけの出来事")) wrong.push("「すべて」で全部が出ない");
  if (f.texts.some((t) => t.includes("dotfiles") && t.includes("メッセージ"))) wrong.push("「すべて」で talk の出来事が流れに出る");
  if (!f.open) wrong.push("「すべて」を押すとメニューが閉じる");
  // 何も選ばなければ何も出さない
  for (const tag of TAG_ORDER) await page.click(`#feedTag-${tag}`);
  f = await feedState(page);
  if (f.texts.length || f.none !== "選んだタグの記録はありません") wrong.push(`何も選ばないときの表示が違う: ${f.none}`);
  await page.click("#feedAll");
  if ((await feedState(page)).pressed.join() !== "すべて") wrong.push("「すべて」に戻せない");
  return wrong;
}

/** 人格のメニューに並ぶ項目。「チャットを開く」「近日の記録」、状態に応じた操作（オンにする・オンラインの人格の「ひと眠り」と「オフにする」）、オフラインの担当の「おいとま」、「担当を増やす」。 */
const personaItems = (me) => [
  "チャットを開く",
  "近日の記録",
  // 右に今の指定（指定なしは「既定」）を並べる
  `モデル${MODEL_CHOICES.find((m) => m.key === me.model)?.label ?? profileModelName(me.profile_model) ?? "既定"}`,
  ...(me.state === "offline" || me.state === "error" ? ["オンにする"] : me.state === "online" ? ["ひと眠り", "オフにする"] : []),
  ...(me.role && me.state === "offline" ? ["おいとま"] : []),
  "担当を増やす",
];

/**
 * 見出しのバー。高さ 56px（大きな画面では 0.875 倍）で、左から「☰」（ドロワーを出していないとき）、人格の絵文字と名前（h1）、「⌄」。
 * 名前はメインが「den」、担当が「den/調査担当」（スラッシュは --muted・太さ 400・不透明度 .6 の読み上げない文字）。絵文字はメインのもの。
 * バーとドロワーには、つながりの状態とセッション名を置かない（1 列）。名前が長いときは名前を先に省き、右端のボタンは形を保つ（scene.nameCut）。
 * 「⌄」を押すと人格のメニューを開く。Esc と外の押下で閉じる。違う点を返す。
 */
async function bandChecks(page, scene) {
  const wrong = [];
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const main = scene.payloads.personas.find((p) => p.repo === me.repo && !p.role) ?? me;
  const h = await page.evaluate(() => {
    const colorOf = window.__color;
    const band = document.getElementById("bhead");
    const br = band.getBoundingClientRect();
    const h1 = band.querySelector("h1.bpn");
    const nm = h1?.querySelector(".bnm");
    const sep = h1?.querySelector(".hsep");
    const ss = sep && getComputedStyle(sep);
    const pick = document.getElementById("personaPick");
    // バーの右のボタン（2 列は絞り込みとイシューを開くボタン）。右端は最後の子
    const rights = [...band.querySelectorAll(".bright > *")];
    const right = rights.at(-1);
    const pr = pick?.getBoundingClientRect(), hr = h1?.getBoundingClientRect();
    return {
      height: br.height / (document.documentElement.currentCSSZoom || 1),
      // 1px の線。コンソールを縮めて描く画面では、ブラウザが画面の 1px に丸めるので、コンソールの px では 1px から 1 / 倍率 px になる
      line: getComputedStyle(band).borderBottomColor === colorOf("--line") && parseFloat(getComputedStyle(band).borderBottomWidth) >= 1 - 1e-3 && parseFloat(getComputedStyle(band).borderBottomWidth) <= 1 / (document.documentElement.currentCSSZoom || 1) + 1e-3,
      menu: !!document.getElementById("drawerBtn"),
      first: band.querySelector(".bleft")?.firstElementChild?.id ?? null,
      name: h1?.textContent ?? null,
      emoji: h1?.querySelector(".bpe")?.textContent ?? null,
      sep: sep ? sep.textContent === "/" && sep.getAttribute("aria-hidden") === "true" && ss.color === colorOf("--muted") && ss.fontWeight === "400" && ss.opacity === "0.6" : null,
      // 入らない名前は、CSS の「…」で省く
      cut: nm ? nm.scrollWidth > nm.clientWidth + 0.5 && getComputedStyle(nm).textOverflow === "ellipsis" : null,
      title: h1?.getAttribute("title") ?? null,
      // 名前の箱の右端と「⌄」の間。省いたときは、箱の中の「…」の後ろの余り（最大 1 字分）を足した間になる
      gap: nm && pick ? Math.round((pr.left - nm.getBoundingClientRect().right) / (document.documentElement.currentCSSZoom || 1)) : null,
      font: nm ? parseFloat(getComputedStyle(nm).fontSize) : null,
      pick: pick ? { label: pick.getAttribute("aria-label"), popup: pick.getAttribute("aria-haspopup"), expanded: pick.getAttribute("aria-expanded"), after: pr.left >= hr.right - 0.5, mid: Math.abs(pr.top + pr.height / 2 - (hr.top + hr.height / 2)) < 1 } : null,
      // 右のボタンはどれも省かない（内容の幅いっぱいに出る）。右端のボタンはバーからはみ出さない
      rightWhole: right ? rights.every((el) => el.scrollWidth <= el.clientWidth + 0.5) && Math.round(right.getBoundingClientRect().right) <= Math.round(br.right) : null,
      // 2 列: 絞り込みの 1 つのボタンと「ログ | イシュー」の切り替えの間（コンソールの px）。名前の「⌄」と絞り込みの間（名前に回した幅が残っているか）
      two: band.classList.contains("c2") ? (() => {
        const feed = document.getElementById("feedBox")?.getBoundingClientRect(), open = band.querySelector(".bswitch")?.getBoundingClientRect(), z = document.documentElement.currentCSSZoom || 1;
        return { one: !!document.querySelector("#feedBox.bpickwrap #feedPick > svg"), gap: feed && open ? (open.left - feed.right) / z : null, order: feed && open ? feed.right <= open.left : null, room: feed ? (feed.left - pr.right) / z : null };
      })() : null,
      // バーとドロワーには、つながりの状態とセッション名を置かない（1 列）。見出しのカードと畳んだ行も残さない
      stray: [...document.querySelectorAll("#bhead .dot, #bhead .sess, #bhead .chip, #drawer .sline, #drawer .sess, .phead, .mini, #loghead, #teamBtn")].map((el) => el.className || el.id),
    };
  });
  if (Math.abs(h.height - 56) > 0.5 || !h.line) wrong.push(`見出しの帯が高さ 56px で --line の線を持たない: ${h.height}`);
  if (h.menu && h.first !== "drawerBtn") wrong.push("見出しの帯の左端が「☰」でない");
  const fullText = me.role ? `${me.display_name}/${me.role}` : me.display_name;
  // 返事待ちの人格は、読み上げ名とツールチップの後ろに「（返事待ち）」を足す（#449）
  const wait = me.awaiting_reply ? "（返事待ち）" : "";
  const name = `${main.emoji}${fullText}${wait}`;
  if (h.name !== name || h.emoji !== main.emoji || h.title !== `${fullText}${wait}`) wrong.push(`名前が違う: ${h.name}（${name}）`);
  // 名前の箱と「⌄」の間は 6px。省いたときは、見た目の間は「…」の後ろの余り（箱の中、1 字分未満）の分だけ広がってよいので、箱の間が 6px 以上 1 字分未満かを見る
  if (h.gap === null || h.gap < 6 || h.gap >= 6 + h.font) wrong.push(`名前と「⌄」の間が 6px 以上 1 字分未満でない: ${h.gap}`);
  if (me.role && !h.sep) wrong.push("担当の名前のスラッシュが --muted・太さ 400・不透明度 .6 の読み上げない文字でない");
  if (!me.role && h.sep !== null) wrong.push("メインの名前にスラッシュがある");
  const full = me.role ? `${me.display_name}/${me.role}` : me.display_name;
  if (!h.pick || h.pick.label !== `${full} の操作` || h.pick.popup !== "menu" || h.pick.expanded !== "false" || !h.pick.after || !h.pick.mid) wrong.push(`名前の横に人格のメニューを開く「⌄」がない: ${JSON.stringify(h.pick)}`);
  // nameCut: 幅ごとの、名前を「…」で省くか
  const cut = scene.nameCut?.[page.viewportSize().width];
  if (cut !== undefined && h.cut !== cut) wrong.push(cut ? "長い名前が「…」で省かれていない" : `名前が省かれている: ${h.cut}`);
  if (h.rightWhole === false) wrong.push("帯の右のボタンが省かれているか、右端のボタンが帯からはみ出す");
  if (h.two && (!h.two.one || !h.two.order || h.two.gap === null || Math.abs(h.two.gap - 48) > 0.5 || h.two.room < 0)) wrong.push(`2 列で、「⏷ すべて ⌄」が「ログ | イシュー」の切り替えの 48px 左にない: ${JSON.stringify(h.two)}`);
  if (h.stray.length) wrong.push(`帯かドロワーに、状態・セッション名・見出しのカードが残っている: ${h.stray.join(", ")}`);
  wrong.push(...(await personaMenuChecks(page, me)));
  return wrong;
}

/** 人格のメニュー。「⌄」の真下に、状態に応じた項目を開く。開いてもフォーカスは「⌄」のまま。Esc と外の押下で閉じる。違う点を返す。 */
async function personaMenuChecks(page, me) {
  const wrong = [];
  await page.click("#personaPick");
  const m = await page.evaluate(() => {
    const menu = document.getElementById("personaMenu");
    const pick = document.getElementById("personaPick").getBoundingClientRect();
    const r = menu.getBoundingClientRect();
    return {
      shown: !menu.hidden && r.height > 0,
      // サブメニュー（近日の記録）の項目は数えない
      items: [...menu.querySelectorAll(':scope > [role="menuitem"]')].map((b) => b.textContent.trim()),
      below: r.top >= pick.bottom,
      expanded: document.getElementById("personaPick").getAttribute("aria-expanded"),
      focused: document.activeElement?.id ?? null,
    };
  });
  if (!m.shown || !m.below || m.expanded !== "true") wrong.push(`「⌄」で人格のメニューが真下に開かない: ${JSON.stringify(m)}`);
  if (m.items.join() !== personaItems(me).join()) wrong.push(`人格のメニューの項目が違う: ${m.items.join()}`);
  if (m.focused !== "personaPick") wrong.push(`メニューを開くとフォーカスが動く: ${m.focused}`);
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("人格のメニューが Esc で閉じない");
  await page.click("#personaPick");
  // 外（見出しのバーの、名前と右端のボタンの間）を押す
  const out = await page.evaluate(() => {
    const b = document.getElementById("bhead").getBoundingClientRect();
    const p = document.getElementById("personaPick").getBoundingClientRect();
    return { x: p.right + 6, y: b.top + b.height / 2 };
  });
  await page.mouse.click(out.x, out.y);
  if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("人格のメニューが外を押しても閉じない");
  await page.evaluate(() => document.activeElement?.blur());
  return wrong;
}

/**
 * ステータスバー（ペインを並べる幅）。本文の下端（ドロワーの右）に高さ 28px で置き、左から、つながりの状態、自動復帰（付いているときだけ）、セッション名、リポジトリ、ディレクトリ。
 * メインかどうかは出さない。長いリポジトリ名とディレクトリは末尾を「…」で省く。アイコンと字の上下の中心を揃える。
 * session_url があれば、セッション名を新しいタブで開くリンクにする。違う点を返す。
 */
async function statusChecks(page, scene) {
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const s = await page.evaluate(() => {
    const line = document.querySelector("#statusbar .sline");
    if (!line) return null;
    const z = document.documentElement.currentCSSZoom || 1;
    const r = line.getBoundingClientRect();
    const drawer = document.getElementById("drawer").getBoundingClientRect();
    const docked = document.documentElement.classList.contains("den-dock");
    const items = [...line.querySelectorAll(":scope > .si")];
    const sess = line.querySelector(".sess");
    return {
      height: r.height / z,
      bottom: Math.abs(r.bottom - window.innerHeight) < 1,
      left: Math.round(r.left - (docked ? drawer.right : 0)),
      right: Math.abs(r.right - window.innerWidth) < 1,
      // 本文の列はステータスバーの上で終わる
      above: [...document.querySelectorAll("#view .wc")].every((c) => c.getBoundingClientRect().bottom <= r.top + 0.5),
      texts: items.map((i) => i.querySelector(".sv").textContent),
      // アイコン（点と SVG）と字の縦の中心
      mids: items.every((i) => {
        const ic = i.querySelector(".dot, .sic svg");
        const tv = i.querySelector(".sv");
        if (!ic) return true;
        const a = ic.getBoundingClientRect(), b = tv.getBoundingClientRect();
        return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) <= 1;
      }),
      ellipsis: [...line.querySelectorAll(".long .sv")].every((v) => getComputedStyle(v).textOverflow === "ellipsis" && getComputedStyle(v).overflow === "hidden"),
      cut: [...line.querySelectorAll(".long .sv")].some((v) => v.scrollWidth > v.clientWidth + 0.5),
      inside: items.every((i) => i.getBoundingClientRect().right <= r.right + 0.5),
      sess: sess ? { tag: sess.tagName, href: sess.getAttribute("href"), target: sess.getAttribute("target"), rel: sess.getAttribute("rel"), label: sess.getAttribute("aria-label") } : null,
      tabs: !!document.querySelector("#statusbar .tablist"),
    };
  });
  if (!s) return ["面を並べる幅にステータスバーがない"];
  const wrong = [];
  if (Math.abs(s.height - 28) > 0.5 || !s.bottom || s.left !== 0 || !s.right) wrong.push(`ステータスバーが本文の下端に高さ 28px で置かれていない: ${JSON.stringify(s)}`);
  if (!s.above) wrong.push("本文の列がステータスバーの下まで伸びている");
  if (s.tabs) wrong.push("面を並べる幅に下のタブがある");
  const want = [scene.state ?? STATE_LABEL[me.state], ...(me.caffeinate ? ["自動復帰"] : []), ...(me.session_id ? [me.session_id.slice(0, 8)] : []), ...(me.repo_full ? [me.repo_full] : []), ...(me.workdir ? [me.workdir] : [])];
  if (s.texts.join() !== want.join()) wrong.push(`ステータスバーの中身が違う: ${s.texts.join(", ")}`);
  if (!s.mids) wrong.push("ステータスバーのアイコンと字の上下の中心が揃っていない");
  if (!s.ellipsis || !s.inside) wrong.push("長いリポジトリ名かディレクトリが末尾で省かれていない");
  if (scene.statusCut !== undefined && s.cut !== scene.statusCut) wrong.push(`長いリポジトリ名かディレクトリを省くかが違う: ${s.cut}`);
  if (me.session_id) {
    const name = me.session_id.slice(0, 8);
    if (me.session_url && (s.sess?.tag !== "A" || s.sess.href !== me.session_url || s.sess.target !== "_blank" || s.sess.rel !== "noopener" || s.sess.label !== `セッションを開く（${name}）`)) wrong.push(`セッション名が session_url を新しいタブで開くリンクでない: ${JSON.stringify(s.sess)}`);
    if (!me.session_url && s.sess?.tag === "A") wrong.push("session_url がないのにセッション名がリンク");
  }
  return wrong;
}

const ACT_TOOL = { オフにする: "turn_off", オンにする: "turn_on" };

/** 人格のメニューの最初に、状態に応じた自分の操作があり、押すと自分を操作するか。scene.own は項目の文字。違う点を返す。 */
async function ownActChecks(page, scene) {
  const wrong = [];
  const own = await ownButton(page);
  const sel = own.sel;
  const labels = await page.$$eval(sel, (els) => els.map((el) => el.textContent.trim()));
  if (labels[0] !== scene.own) {
    await own.close();
    return [`人格のメニューの自分の操作が違う: ${labels.join()}`];
  }
  const before = await page.evaluate(() => window.__calls.length);
  await page.click(sel);
  const asked = (c) => !c.tool.startsWith("push:") && c.tool !== "events";
  await page.waitForFunction((n) => window.__calls.slice(n).some((c) => !c.tool.startsWith("push:") && c.tool !== "events"), before);
  const calls = await page.evaluate((n) => window.__calls.slice(n), before).then((all) => all.filter(asked).map((c) => ({ tool: c.tool, input: c.input })));
  const want = { tool: ACT_TOOL[scene.own], input: { id: scene.scope } };
  if (JSON.stringify(calls[0]) !== JSON.stringify(want)) wrong.push(`人格のメニューの自分の操作の呼び方が違う: ${JSON.stringify(calls)}`);
  await page.waitForSelector("#toasts .toast");
  await own.close();
  if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("押した後も人格のメニューが閉じない");
  return wrong;
}

/**
 * 人格のメニューの「ひと眠り」。オンラインの人格の「オフにする」のすぐ上にある。開いたメニューを撮る（-nap-menu）。
 * 押すと、確かめのダイアログを出さずに ask_nap（{ id }）を呼んでメニューを閉じ、「<名前> に、ひと眠りの声をかけました」と知らせる。
 * ログには「おやすみなさいの声をかけた」が、ほかの den の記録と同じ den の家のアイコンで足される。そこを撮る（-nap-asked）。違う点を返す。
 */
async function napChecks(page, scene) {
  const wrong = [];
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const full = me.role ? `${me.display_name}/${me.role}` : me.display_name;
  const nap = await ownButton(page, "ask_nap");
  const items = await page.$$eval('#personaMenu > [role="menuitem"]', (els) => els.map((el) => el.textContent.trim()));
  if (items[items.indexOf("ひと眠り") + 1] !== "オフにする") wrong.push(`「ひと眠り」が「オフにする」のすぐ上にない: ${items.join()}`);
  await shoot(page, scene, "nap-menu");
  const before = await page.evaluate(() => window.__calls.length);
  await page.click(nap.sel);
  await page.waitForFunction((n) => window.__calls.slice(n).some((c) => c.tool === "ask_nap"), before);
  // 頼むのは ask_nap だけ（オフにする・オンにするなどは呼ばない）
  const acts = ["ask_nap", "turn_on", "turn_off", "retire"];
  const calls = await page.evaluate((n) => window.__calls.slice(n), before).then((all) => all.filter((c) => acts.includes(c.tool)).map((c) => ({ tool: c.tool, input: c.input })));
  if (JSON.stringify(calls) !== JSON.stringify([{ tool: "ask_nap", input: { id: scene.scope } }])) wrong.push(`「ひと眠り」の呼び方が違う: ${JSON.stringify(calls)}`);
  const said = `${full} に、ひと眠りの声をかけました`;
  await page.waitForFunction((t) => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent.includes(t)), said, { timeout: 5000 }).catch(() => wrong.push(`「${said}」と知らせない`));
  const ev = await page.waitForFunction(() => {
    const row = [...document.querySelectorAll(".ev")].find((el) => el.querySelector(".evt")?.textContent === "おやすみなさいの声をかけた");
    const paths = [...(row?.querySelectorAll(".ics svg path") ?? [])].map((p) => p.getAttribute("d"));
    return row && { paths, label: row.querySelector(".ics")?.getAttribute("aria-label") ?? null };
  }, null, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => null);
  if (!ev) wrong.push("ログに「おやすみなさいの声をかけた」が足されない");
  // den の家（panel/icons.js の TAG_PATHS.den）
  else if (JSON.stringify(ev.paths) !== JSON.stringify(["M2.5 7.5L8 3l5.5 4.5", "M4 6.5V13h8V6.5"]) || ev.label !== "den") wrong.push(`「おやすみなさいの声をかけた」のアイコンが den の家でない: ${JSON.stringify(ev)}`);
  const dialog = await page.evaluate(() => !!document.querySelector('[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])'));
  if (dialog) wrong.push("「ひと眠り」を押すと確かめのダイアログが出る");
  if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("押した後も人格のメニューが閉じない");
  await shoot(page, scene, "nap-asked");
  await nap.close();
  return wrong;
}

/**
 * 人格のメニューの「おいとま」（オフラインの担当だけ）。押すと、すぐには retire を呼ばず、確認を出す。
 * 1 列では下からのシート（上につまみ）、ペインを並べる幅では真ん中のダイアログ。確認を出したところを撮る（-retire-ask）。
 * 「キャンセル」と Esc では何も呼ばずに閉じ、「おいとま」で閉じて retire（{ id }）を呼び、「<名前> がおいとましました」と知らせる。違う点を返す。
 */
async function retireChecks(page, scene) {
  const wrong = [];
  const me = scene.payloads.personas.find((p) => p.id === scene.scope);
  const full = `${me.display_name}/${me.role}`;
  const main = scene.payloads.personas.find((p) => p.repo === me.repo && !p.role);
  const acts = ["ask_nap", "turn_on", "turn_off", "retire"];
  const callsFrom = (n) => page.evaluate((n) => window.__calls.slice(n), n).then((all) => all.filter((c) => acts.includes(c.tool)).map((c) => ({ tool: c.tool, input: c.input })));
  const open = async () => {
    const r = await ownButton(page, "retire");
    await page.click(r.sel);
    return page.waitForSelector("#retireSheet", { timeout: 3000 }).then(() => true).catch(() => false);
  };
  const before = await page.evaluate(() => window.__calls.length);
  if (!(await open())) return ["「おいとま」を押しても確認が出ない"];
  await page.waitForTimeout(300); // 出てくる動きを待つ
  const s = await page.evaluate(() => {
    const d = document.getElementById("retireSheet");
    return {
      menu: !document.getElementById("personaMenu").hidden,
      title: d.querySelector("h2")?.textContent.trim() ?? null,
      lead: d.querySelector(".tlead")?.textContent.trim() ?? null,
      items: [...d.querySelectorAll(".tlist li")].map((el) => el.textContent.trim()),
      buttons: [...d.querySelectorAll(".rbtns button")].map((el) => el.textContent.trim()),
      dialog: d.classList.contains("rdlg"),
      grab: !!d.querySelector(".sgrab"),
      cols: document.documentElement.classList.contains("den-cols"),
      inert: document.querySelector(".layout")?.inert ?? null,
      danger: getComputedStyle(document.getElementById("retireGo")).backgroundColor,
      crit: (() => { const el = document.createElement("i"); el.style.color = "var(--crit)"; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); return c; })(),
    };
  });
  if (s.menu) wrong.push("確認を出しても人格のメニューが閉じない");
  if (s.title !== `${full} をおいとましますか`) wrong.push(`確認の見出しが違う: ${s.title}`);
  if (s.lead !== "この担当は一覧から削除され、元に戻せません。") wrong.push(`確認の本文が違う: ${s.lead}`);
  const items = [`作業中の issue と、その issue のマージ権は、メイン（${main.display_name}）に移ります`, "答えを待つ質問は取り下げます"];
  if (s.items.join() !== items.join()) wrong.push(`確認の箇条書きが違う: ${s.items.join(", ")}`);
  if (s.buttons.join() !== "キャンセル,おいとま") wrong.push(`確認のボタンが違う: ${s.buttons.join(", ")}`);
  if (s.dialog !== s.cols || s.grab === s.cols) wrong.push(`確認の出し方が違う（面を並べる幅はダイアログ、1 列はつまみのあるシート）: ${JSON.stringify(s)}`);
  if (s.inert !== true) wrong.push("確認を出している間も後ろを押せる");
  if (s.danger !== s.crit) wrong.push(`「おいとま」の地が赤（--crit）でない: ${s.danger}`);
  if ((await callsFrom(before)).length) wrong.push(`確認を出しただけで操作を呼んだ: ${JSON.stringify(await callsFrom(before))}`);
  await shoot(page, scene, "retire-ask");
  // 「キャンセル」は何も呼ばずに閉じ、「⌄」にフォーカスを戻す
  await page.click("#retireCancel");
  await page.waitForTimeout(200);
  const cancel = await page.evaluate(() => ({ open: !!document.getElementById("retireSheet"), focused: document.activeElement?.id ?? null }));
  if (cancel.open) wrong.push("「キャンセル」で確認が閉じない");
  if (cancel.focused !== "personaPick") wrong.push(`「キャンセル」の後のフォーカスが「⌄」にない: ${cancel.focused}`);
  // Esc も何も呼ばずに閉じる
  if (await open()) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    if (await page.$("#retireSheet")) wrong.push("Esc で確認が閉じない");
  } else wrong.push("2 回目に「おいとま」を押しても確認が出ない");
  if ((await callsFrom(before)).length) wrong.push(`「キャンセル」か Esc で操作を呼んだ: ${JSON.stringify(await callsFrom(before))}`);
  // 出している間は、Alt+↑↓ で人格を替えない
  if (await open()) {
    const path = await page.evaluate(() => location.pathname);
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowUp");
    await page.waitForTimeout(200);
    const k = await page.evaluate(() => ({ open: !!document.getElementById("retireSheet"), path: location.pathname }));
    // 替わったら、この先の確かめ（同じ担当の確認）はできないので止める
    if (!k.open || k.path !== path) return [...wrong, `確認を出している間に Alt+↑↓ で人格が替わった: ${JSON.stringify(k)}`];
    // 担当がオンになったら閉じ、フォーカスは「⌄」へ動かさない
    await page.evaluate((id) => window.__setState(id, "online"), me.id);
    await page.waitForFunction(() => !document.getElementById("retireSheet"), null, { timeout: 3000 }).catch(() => wrong.push("担当がオンになっても確認が閉じない"));
    await page.waitForTimeout(200);
    if ((await page.evaluate(() => document.activeElement?.id ?? null)) === "personaPick") wrong.push("担当がオンになって閉じたときに、フォーカスを「⌄」へ動かした");
    await page.evaluate((id) => window.__setState(id, "offline"), me.id);
    await page.waitForSelector("#pact-retire", { state: "attached", timeout: 3000 }).catch(() => wrong.push("担当がオフラインに戻っても「おいとま」が出ない"));
  } else wrong.push("Esc の後に「おいとま」を押しても確認が出ない");
  // 「おいとま」で閉じて retire を呼ぶ
  if (await open()) {
    const n = await page.evaluate(() => window.__calls.length);
    await page.click("#retireGo");
    await page.waitForFunction((n) => window.__calls.slice(n).some((c) => c.tool === "retire"), n, { timeout: 3000 }).catch(() => {});
    const calls = await callsFrom(n);
    if (JSON.stringify(calls) !== JSON.stringify([{ tool: "retire", input: { id: scene.scope } }])) wrong.push(`「おいとま」の呼び方が違う: ${JSON.stringify(calls)}`);
    if (await page.$("#retireSheet")) wrong.push("「おいとま」を押しても確認が閉じない");
    const said = `${full} がおいとましました`;
    await page.waitForFunction((t) => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent.includes(t)), said, { timeout: 5000 }).catch(() => wrong.push(`「${said}」と知らせない`));
  } else wrong.push("3 回目に「おいとま」を押しても確認が出ない");
  return wrong;
}

const MERGE_LABEL = { none: "なし", issues: "イシュー", all: "すべて" };
const ALL_NOTE = "オフにしたときとひと眠りしたときに「なし」に戻ります";

/** マージ権の今の状態。1 列のイシューのタブの、見出しのバーの「⚿ なし ⌄」とそのメニュー、イシューのペインの見出しの下の注意。 */
async function mergeState(page) {
  return page.evaluate(() => {
    const pick = document.getElementById("mergePick");
    const buttons = [...document.querySelectorAll("#mergeMenu [data-merge-mode]")];
    const on = buttons.find((b) => b.getAttribute("aria-checked") === "true");
    return {
      row: !!pick && buttons.length === 3,
      // 項目の文字。lit-html の目印のコメントは読まない
      pressed: on ? [...on.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("") : null,
      count: pick?.querySelector(".mcount")?.textContent ?? null,
      // 送る間は aria-disabled にする。disabled にするとフォーカスが外れるので使わない
      disabled: buttons.map((b) => b.getAttribute("aria-disabled") === "true"),
      native: [...buttons, ...document.querySelectorAll(".worksec [data-swipe-act]")].some((b) => b.disabled),
      note: document.querySelector("#mergeNote .mnote")?.textContent ?? null,
      error: document.querySelector("#mergeNote .merr")?.textContent ?? null,
      focused: document.activeElement?.id ?? null,
    };
  });
}

/** 1 列で、イシューのタブに替えて、見出しのバーの「⚿ なし ⌄」でマージ権のメニューを開く。 */
async function openMergeMenu(page) {
  if (!(await page.$("#mergePick"))) {
    await page.click("#tab-issues");
    await page.waitForSelector("#mergePick");
  }
  if (await page.evaluate(() => document.getElementById("mergeMenu").hidden)) await page.click("#mergePick");
  await page.waitForSelector("#mergeMenu:not([hidden])");
}

/** set_merge の呼び出し。 */
const mergeCalls = (page) => page.evaluate(() => window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input));

/**
 * マージ権のボタンとメニューが、場面の期待（scene.merge の mode と count）どおりの形と見た目か。メニューを開いている前提。
 * メニューは「なし」「イシュー」「すべて」で、選んでいる項目にチェック。ボタンは「イシュー」なら --accent、「すべて」なら --warn の色で、数のバッジを出す。
 * 「すべて」の注意と失敗の理由は、イシューのペインの見出しのすぐ下に出す。違う点を返す。
 */
async function mergeChecks(page, scene) {
  const wrong = [];
  const s = await mergeState(page);
  if (!s.row) return ["見出しの帯にマージ権のボタンかメニューがない"];
  if (s.pressed !== MERGE_LABEL[scene.merge.mode]) wrong.push(`選んだマージ権が違う: ${s.pressed}`);
  if (s.count !== (scene.merge.count ?? null)) wrong.push(`イシューの札が違う: ${s.count}`);
  if (s.note !== (scene.merge.mode === "all" ? ALL_NOTE : null)) wrong.push(`下の注意が違う: ${s.note}`);
  if (s.error !== null) wrong.push(`余計な失敗の理由がある: ${s.error}`);
  const look = await page.evaluate(() => {
    const colorOf = window.__color;
    const pick = document.getElementById("mergePick");
    const menu = document.getElementById("mergeMenu");
    const items = [...menu.querySelectorAll("[data-merge-mode]")];
    const on = items.find((b) => b.getAttribute("aria-checked") === "true");
    const count = pick.querySelector(".mcount");
    const note = document.querySelector("#mergeNote .mnote");
    const pr = pick.getBoundingClientRect(), mr = menu.getBoundingClientRect();
    return {
      items: items.map((b) => [...b.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("")).join(),
      roles: items.every((b) => b.getAttribute("role") === "menuitemradio") && menu.getAttribute("aria-label") === "マージ権",
      // チェックは選んだ項目だけに見せる
      checks: items.map((b) => getComputedStyle(b.querySelector(".ck svg")).visibility === "visible"),
      on: items.indexOf(on),
      below: Math.round(mr.top - pr.bottom) === 6 && Math.round(pr.right - mr.right) === 0,
      key: !!pick.querySelector("svg[data-icon='key']"),
      accent: getComputedStyle(pick).color === colorOf("--accent"),
      warn: getComputedStyle(pick).color === colorOf("--warn") && getComputedStyle(pick).backgroundColor === colorOf("--warn-soft"),
      noteColor: note ? getComputedStyle(note).color === colorOf("--warn") : null,
      countLook: count ? getComputedStyle(count).backgroundColor === colorOf("--accent") && getComputedStyle(count).color === "rgb(255, 255, 255)" : null,
      // 注意は見出しのバーのすぐ下（一覧の上）
      noteAt: note ? Math.round(document.getElementById("mergeNote").getBoundingClientRect().top - document.getElementById("bhead").getBoundingClientRect().bottom) : null,
    };
  });
  if (look.items !== "なし,イシュー,すべて" || !look.roles) wrong.push(`メニューの項目が違う: ${look.items}`);
  if (look.checks.filter(Boolean).length !== 1 || !look.checks[look.on]) wrong.push(`チェックが選んだ項目だけに付いていない: ${look.checks.join()}`);
  if (!look.below) wrong.push("メニューがボタンの真下に右端を揃えて開かない");
  if (!look.key) wrong.push("ボタンに鍵のアイコンがない");
  if (scene.merge.mode === "issues" && !look.accent) wrong.push("「イシュー」のボタンが --accent の色でない");
  if (scene.merge.mode === "all" && (!look.warn || !look.noteColor)) wrong.push("「すべて」のボタンと注意が --warn の色でない");
  if (scene.merge.count && !look.countLook) wrong.push("札が --accent の地に白でない");
  if (look.noteAt !== null && look.noteAt !== 0) wrong.push(`注意が見出しの帯のすぐ下にない: ${look.noteAt}`);
  return wrong;
}

/** GitHub のプロフィール画像の置き場を、撮影の画像に差し替える。`avatars` は番号（/u/<番号>）から画像の地の色。ない番号は 404。 */
async function routeAvatars(context, avatars) {
  await context.route("https://avatars.githubusercontent.com/**", (route) => {
    const id = /\/u\/(\d+)/.exec(new URL(route.request().url()).pathname)?.[1];
    const fill = id === undefined ? undefined : avatars[id];
    if (!fill) return route.fulfill({ status: 404, body: "" });
    const body = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60"><rect width="60" height="60" fill="${fill}"/><circle cx="30" cy="23" r="11" fill="#ffffff" fill-opacity=".85"/><path d="M8 60c3-14 12-20 22-20s19 6 22 20z" fill="#ffffff" fill-opacity=".85"/></svg>`;
    return route.fulfill({ status: 200, contentType: "image/svg+xml", body });
  });
}

/**
 * 同僚が立てた issue の作者（scene.authors）。違う点を返す。作者は scene.authors の issue にだけ、人格のバッジの後、時間の前に出る。
 * 丸いプロフィール画像（20px）とアカウント名（12.5px、--warn。12em まで、長ければ「…」）を 5px 空けて並べ、バッジ・時間と縦の中心を揃える。読み上げ名は「<アカウント名> が作成」。
 * 画像を読み込めなければ（image: false）、丸の中に名前の頭文字（地 --surface-2、字 --muted）を見せる。
 */
async function authorChecks(page, scene) {
  const want = scene.authors ?? {};
  // 画像の読み込みが終わる（読めたか、失敗して隠した）まで待つ
  await page.waitForFunction(() => [...document.querySelectorAll(".worksec .wav img")].every((img) => img.complete && (img.hidden || img.naturalWidth > 0)));
  const found = await page.evaluate(() => {
    const colorOf = window.__color;
    const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
    const out = {};
    for (const li of document.querySelectorAll(".worksec .work > li")) {
      const auth = li.querySelector(":scope > .wsw .wauth, :scope > .wrow .wauth");
      if (!auth) continue;
      const key = li.querySelector(".wn").textContent;
      const av = auth.querySelector(".wav");
      const name = auth.querySelector(".wan");
      const img = av.querySelector("img");
      const shown = !!img && !img.hidden && getComputedStyle(img).display !== "none" && img.naturalWidth > 0;
      const a = getComputedStyle(av);
      const n = getComputedStyle(name);
      const ar = av.getBoundingClientRect();
      const prev = auth.previousElementSibling;
      const next = auth.nextElementSibling;
      const others = [...auth.parentElement.querySelectorAll(":scope > .wwho")];
      const center = mid(av);
      const bad = [
        auth.parentElement.matches(".wm") || "meta 行にない",
        (!prev || prev.matches(".wwho, .wlater, .wmade")) || `前が札でない: ${prev?.className}`,
        (!!next && next.tagName === "SPAN" && !next.className && next.textContent.startsWith("· ")) || `後ろが時間でない: ${next?.textContent}`,
        (auth.getAttribute("role") === "img" && auth.getAttribute("aria-label") === `${name.textContent} が作成`) || `読み上げ ${auth.getAttribute("aria-label")}`,
        (Math.abs(ar.width - 20) < 0.01 && Math.abs(ar.height - 20) < 0.01) || `丸の大きさ ${ar.width}x${ar.height}`,
        a.borderTopLeftRadius === "50%" || `丸の角 ${a.borderTopLeftRadius}`,
        Math.abs(auth.getBoundingClientRect().height - 20) < 0.01 || `高さ ${auth.getBoundingClientRect().height}`,
        Math.abs(name.getBoundingClientRect().left - ar.right - 5) < 0.6 || `画像と名前の間 ${name.getBoundingClientRect().left - ar.right}`,
        n.fontSize === "12.5px" || `名前の字 ${n.fontSize}`,
        // 名前は 12em まで。長ければ「…」で切る
        name.getBoundingClientRect().width <= 12 * 12.5 + 0.5 || `名前の幅 ${name.getBoundingClientRect().width}`,
        (name.scrollWidth <= name.clientWidth || n.textOverflow === "ellipsis") || "長い名前を「…」で切っていない",
        n.color === colorOf("--warn") || `名前の色 ${n.color}`,
        // 同じ行に並ぶバッジ・名前・時間の縦の中心が揃う（折り返して次の行に回ったものは比べない）
        [name, next, ...others].filter((el) => el && el.getBoundingClientRect().top < ar.bottom && el.getBoundingClientRect().bottom > ar.top).every((el) => Math.abs(mid(el) - center) < 1) || "縦の中心が揃っていない",
        // 頭文字は丸の地 --surface-2、字 --muted
        (a.backgroundColor === colorOf("--surface-2") && a.color === colorOf("--muted")) || `頭文字の色 ${a.backgroundColor} ${a.color}`,
        av.textContent.trim() === name.textContent[0].toUpperCase() || `頭文字 ${av.textContent}`,
        // 画像を見せるときは丸いっぱい
        !shown || (Math.abs(img.getBoundingClientRect().width - 20) < 0.01 && Math.abs(img.getBoundingClientRect().height - 20) < 0.01) || "画像が丸いっぱいでない",
      ].filter((x) => x !== true);
      out[key] = { login: name.textContent, image: shown, bad };
    }
    return out;
  });
  const wrong = [];
  const got = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, { login: v.login, image: v.image }]));
  const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [c]) => a.localeCompare(c)));
  if (sorted(got) !== sorted(want)) wrong.push(`作者が違う: ${JSON.stringify(got)}`);
  for (const [key, v] of Object.entries(found)) if (v.bad.length) wrong.push(`${key}: ${v.bad.join(", ")}`);
  return wrong;
}

/**
 * 立てた・出した人格のバッジ（scene.creators。番号 → 名前）。違う点を返す。issue のバッジは「イシュー」と「要検討」の行にだけ、
 * 人格のバッジ（なければ「要検討」のバッジか meta 行の頭）の後、時間の前に出る。後ろに「·」は入れない。
 * PR のバッジ（#1028）は、issue の下の PR の行と作業中に入った PR の行（固定の枠も）に、人格のバッジ（なければ meta 行の頭）の後、ブランチの前に出る。
 * 人格のバッジと同じピル（高さ 20px、角丸いっぱい、枠 1.5px、字 12.5px）で、枠 --line、字 --muted、地 --surface。読み上げ名は「<名前> が作成」（担当の「 / 」は読み上げない）。
 */
async function creatorChecks(page, scene) {
  const want = scene.creators ?? {};
  const found = await page.evaluate(() => {
    const colorOf = window.__color;
    const probe = document.body.appendChild(Object.assign(document.createElement("div"), { style: "border: 1.5px solid; position: absolute" }));
    const edge = getComputedStyle(probe).borderTopWidth;
    probe.remove();
    const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
    const out = {};
    for (const made of document.querySelectorAll(":is(.worksec, #wmine) .wmade")) {
      const li = made.closest(".work > li");
      const row = made.closest(".wrow");
      const pr = row.classList.contains("pr");
      const key = row.querySelector(".wn").textContent;
      const s = getComputedStyle(made);
      const prev = made.previousElementSibling;
      const next = made.nextElementSibling;
      const name = made.textContent.trim();
      const nm = made.querySelector(".wmn");
      const bad = [
        made.parentElement.matches(".wm") || "meta 行にない",
        // issue の行は「イシュー」と「要検討」だけ（作業中の行と固定の枠には出さない）
        (pr || li.classList.contains("later") || (!li.classList.contains("ext") && !li.classList.contains("queue"))) || `まとまりが違う: ${li.className}`,
        (!prev || prev.matches(pr ? ".wwho" : ".wwho, .wlater")) || `前が札でない: ${prev?.className}`,
        // issue の行の後ろは同僚の作者、時間（「·」で始めない）、ラベルのどれか。PR の行の後ろはブランチ
        (pr
          ? (!next || next.matches(".wbr"))
          : (!next || next.matches(".wlabel, .wauth") || (next.tagName === "SPAN" && !next.className && !next.textContent.startsWith("·")))) || `後ろが違う: ${next?.className} ${next?.textContent}`,
        (made.getAttribute("role") === "img" && made.getAttribute("aria-label") === `${name.replace(" / ", " ")} が作成`) || `読み上げ ${made.getAttribute("aria-label")}`,
        !name.includes("undefined") && !name.includes("null") || `名前 ${name}`,
        // 長い名前は meta 行に収め、「…」で切る
        made.getBoundingClientRect().width <= made.parentElement.getBoundingClientRect().width + 0.5 || `幅 ${made.getBoundingClientRect().width}`,
        (nm.scrollWidth <= nm.clientWidth || getComputedStyle(nm).textOverflow === "ellipsis") || "長い名前を「…」で切っていない",
        s.fontSize === "12.5px" || `字 ${s.fontSize}`,
        s.borderTopLeftRadius === "999px" || `角 ${s.borderTopLeftRadius}`,
        s.borderTopWidth === edge || `縁 ${s.borderTopWidth}（1.5px は ${edge}）`,
        Math.abs(made.getBoundingClientRect().height - 20) < 0.01 || `高さ ${made.getBoundingClientRect().height}`,
        (s.borderTopColor === colorOf("--line") && s.color === colorOf("--muted") && s.backgroundColor === colorOf("--surface")) || `色 ${s.borderTopColor} ${s.color} ${s.backgroundColor}`,
        // 同じ行に並ぶバッジ・時間と縦の中心が揃う
        [prev, next].filter((el) => el && el.getBoundingClientRect().top < made.getBoundingClientRect().bottom && el.getBoundingClientRect().bottom > made.getBoundingClientRect().top).every((el) => Math.abs(mid(el) - mid(made)) < 1) || "縦の中心が揃っていない",
      ].filter((x) => x !== true);
      out[key] = { name, bad, cut: nm.scrollWidth > nm.clientWidth };
    }
    return out;
  });
  const wrong = [];
  const got = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.name]));
  const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [c]) => a.localeCompare(c)));
  if (sorted(got) !== sorted(want)) wrong.push(`印が違う: ${JSON.stringify(got)}`);
  for (const [key, v] of Object.entries(found)) if (v.bad.length) wrong.push(`${key}: ${v.bad.join(", ")}`);
  // scene.creatorCut のバッジは、幅 360px で「…」で切れる
  if ((page.viewportSize()?.width ?? 0) <= 360) for (const key of scene.creatorCut ?? []) if (!found[key]?.cut) wrong.push(`${key}: 幅 360px で長い名前が切れていない`);
  return wrong;
}

/**
 * イシューのタブの人格のバッジと、行を左へずらして出すボタン。違う点を返す。
 * バッジは scene.badges の issue だけに、meta 行の頭に、書いた順（「<名前> <アイコン>」の並び）に出る。ずらせるのは issue の行だけ（PR の行と閉じた PR の行はずらせない）。
 * scene.swipe の issue は、行をマウスで左へずらして開き、ボタンの形と色を確かめて -swipe-<内容> で撮る。
 */
async function badgeChecks(page, scene) {
  const wrong = [];
  const b = await page.evaluate(() => {
    const colorOf = window.__color;
    // 一覧と、一番上に固定した作業中の枠
    const rows = [...document.querySelectorAll(":is(.worksec, #wmine) .work > li")];
    const badges = {};
    let head = true, look = true;
    // 縁の算出値は端末の画素に合わせて丸まるので、同じ幅（1.5px）を書いた見本の算出値と比べる
    const probe = document.body.appendChild(Object.assign(document.createElement("div"), { style: "border: 1.5px solid; position: absolute" }));
    const edge = getComputedStyle(probe).borderTopWidth;
    probe.remove();
    for (const li of rows) {
      const key = li.querySelector(".wn")?.textContent;
      const all = [...li.querySelectorAll(":scope > .wsw .wwho, :scope > .wrow .wwho")];
      if (!all.length) continue;
      // バッジごとに「<名前> <アイコン>」。アイコンは対応中の塗りの旗を 🚩、マージ権の鍵を 🔑 で表す
      badges[key] = all.map((badge) => {
        const svgs = [...badge.querySelectorAll(":scope > svg")];
        const icons = svgs.map((s) => ({ flag: "🚩", key: "🔑" })[s.dataset.icon] ?? "?").join("");
        const name = badge.querySelector(".wwn")?.textContent.trim();
        const merge = icons.includes("🔑");
        const s = getComputedStyle(badge);
        const nm = badge.querySelector(".wwn").getBoundingClientRect();
        const gap = svgs.length ? svgs[0].getBoundingClientRect().left - nm.right : 4;
        const said = `${badge.getAttribute("aria-label")}`;
        const wantSaid = `: ${[icons.includes("🚩") ? "対応中" : "", merge ? "マージ権" : ""].filter(Boolean).join("、")}`;
        const bad = [
          s.fontSize === "12.5px" || `字 ${s.fontSize}`,
          s.borderTopLeftRadius === "999px" || `角 ${s.borderTopLeftRadius}`,
          s.borderTopWidth === edge || `縁 ${s.borderTopWidth}（1.5px は ${edge}）`,
          Math.abs(badge.getBoundingClientRect().height - 20) < 0.01 || `高さ ${badge.getBoundingClientRect().height}`,
          svgs.every((v) => { const r = v.getBoundingClientRect(); return Math.round(r.width) === 13 && Math.round(r.height) === 13; }) || "アイコンが 13px でない",
          Math.abs(gap - 4) < 0.6 || `名前とアイコンの間 ${gap}`,
          said.endsWith(wantSaid) || `読み上げ ${said}`,
          !badge.textContent.includes("マージ権") || "「マージ権」の字",
          s.borderTopColor === colorOf("--accent") || `縁の色 ${s.borderTopColor}`,
          (merge ? s.backgroundColor === colorOf("--accent") && s.color === colorOf("--on-accent")
            : s.backgroundColor === colorOf("--surface") && s.color === colorOf("--accent")) || `色 ${s.backgroundColor} ${s.color}`,
        ].filter((x) => x !== true);
        if (bad.length) look = `${key}: ${bad.join(", ")}`;
        return `${name} ${icons}`;
      });
      // meta 行の頭。「要検討」のバッジがあれば、その次。バッジは続けて並ぶ
      const wm = all[0].parentElement;
      const kids = [...wm.children];
      const from = kids[0]?.matches(".wlater") ? 1 : 0;
      if (!wm.matches(".wm") || all.some((b, j) => kids[from + j] !== b)) head = false;
    }
    return {
      badges,
      head,
      look,
      // issue の行と、作業中に入った PR の行（li.queue[data-k^='p']）だけがずらせる
      swipeOnIssue: [...document.querySelectorAll(":is(.worksec, #wmine) .wsw")].every((w) => w.parentElement.matches(".work > li[data-k^='i'], .work > li.queue[data-k^='p']") && !w.closest(".wprs")),
      issues: rows.filter((li) => li.dataset.k?.startsWith("i")).length,
      swipes: document.querySelectorAll(":is(.worksec, #wmine) .wsw").length,
      // 作業中に入った PR の行（#721）。番号の後ろの「PR」のバッジと、ずらせる行
      pulls: rows.filter((li) => li.matches(".queue[data-k^='p']")).map((li) => {
        const pill = li.querySelector(".wt > .wn + .wpr");
        const cs = pill && getComputedStyle(pill);
        return {
          key: li.querySelector(".wn").textContent,
          swipe: !!li.querySelector(":scope > .wsw .wswb[data-swipe-act]"),
          pill: !!pill && pill.textContent === "PR" && cs.fontSize === "11px" && cs.borderTopLeftRadius === "999px" && cs.borderTopWidth === "1px" && cs.borderTopColor === colorOf("--line") && cs.color === colorOf("--muted"),
          // 頭は並びの順番。PR のアイコンは使わない
          lead: !!li.querySelector(".wic.wpos") && !li.querySelector(".wic.pr"),
        };
      }),
    };
  });
  const want = scene.badges ?? {};
  const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [c]) => a.localeCompare(c)));
  if (sorted(b.badges) !== sorted(want)) wrong.push(`札が違う: ${JSON.stringify(b.badges)}`);
  if (!b.head) wrong.push("札が meta 行の頭にない");
  if (b.look !== true) wrong.push(`札の形か色が違う: ${b.look}`);
  const qp = scene.queuedPulls ?? { pill: [], swipe: [] };
  if (!b.swipeOnIssue || b.swipes !== b.issues + qp.swipe.length) wrong.push(`issue の行（と信頼する PR の作業中の行）だけがずらせる形でない: ${b.swipes}/${b.issues}+${qp.swipe.length}`);
  const pk = b.pulls.map((x) => x.key);
  if (pk.slice().sort().join() !== qp.pill.slice().sort().join()) wrong.push(`作業中に入った PR の行が違う: ${pk.join()}`);
  for (const x of b.pulls) {
    if (!x.pill) wrong.push(`${x.key} の「PR」の札が違う`);
    if (!x.lead) wrong.push(`${x.key} の頭が並びの順番でない`);
    if (x.swipe !== qp.swipe.includes(x.key)) wrong.push(`${x.key} のずらせるかが違う: ${x.swipe}`);
  }
  wrong.push(...(await laterChecks(page, scene)));
  // 見出しの初めの形を撮る場面は、「外から」をたたんでいるので foldChecks で確かめる
  if (scene.folds !== "default") wrong.push(...(await externalChecks(page, scene)));
  wrong.push(...(await swipeShots(page, scene)));
  return wrong;
}

/**
 * 行をずらして出すボタン。マージ権のボタン（scene.swipe。作業中の行）と「進める」のボタン（scene.advanceSwipe）と「要検討」「検討」のボタン（scene.laterSwipe）と「受け入れ」のボタン（scene.acceptSwipe）。
 * 行をマウスで左へずらして開き、ボタンの形と色を確かめて -swipe-<内容> で撮る。違う点を返す。
 * イシューの行はボタンが 2 つ（208px ずらす。「要検討」は「進める」の左）。作業中・要検討・外からの行はボタンが 1 つ（104px ずらす。画面の右端）
 */
async function swipeShots(page, scene) {
  const wrong = [];
  const swipes = [
    ...Object.entries(scene.swipe ?? {}).map(([key, kind]) => ({ key, kind, sel: "[data-swipe-act]", right: 0, buttons: [kind] })),
    ...Object.entries(scene.advanceSwipe ?? {}).map(([key, kind]) => ({ key, kind, sel: "[data-advance-act]", right: 0, buttons: ["later", kind] })),
    ...Object.entries(scene.laterSwipe ?? {}).map(([key, kind]) => ({ key, kind, sel: kind === "later" ? "[data-later-act]" : "[data-review-act]", right: kind === "later" ? 104 : 0, buttons: kind === "later" ? ["later", "*"] : ["review"] })),
    ...Object.entries(scene.acceptSwipe ?? {}).map(([key, kind]) => ({ key, kind, sel: "[data-accept-act]", right: 0, buttons: ["accept"] })),
  ];
  for (const { key, kind, sel, right, buttons } of swipes) {
    const n = key.slice(1);
    const slide = `.wsw[data-swipe="${n}"] > .wslide`;
    // 一覧の最後の行はフッターに重なるので、画面の中ほどへ動かしてからずらす
    await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), slide);
    await page.waitForTimeout(100);
    const box = await page.locator(slide).boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width - 20, y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width - 20 - i * 25, y);
    await page.mouse.up();
    await page.waitForTimeout(300);
    const s = await page.evaluate(({ n, sel }) => {
      const colorOf = window.__color;
      const w = document.querySelector(`.wsw[data-swipe="${n}"]`);
      const btn = w.querySelector(`.wswb${sel}`);
      // 画面の右端に接するボタン（一番右のボタン）
      const merge = [...w.querySelectorAll(":scope > .wswb")].map((b) => b.getBoundingClientRect()).reduce((a, b) => (b.right > a.right ? b : a));
      const KINDS = ["add", "remove", "take", "later", "review", "accept", "advance"];
      const r = btn.getBoundingClientRect(), wr = w.getBoundingClientRect(), sr = w.querySelector(".wslide").getBoundingClientRect();
      const cs = getComputedStyle(btn);
      const svg = btn.querySelector("svg").getBoundingClientRect();
      const text = btn.querySelector("span");
      // 大きな画面ではコンソールを縮めて描く。画面の px（getBoundingClientRect）をコンソールの px に直して測る
      const z = document.documentElement.currentCSSZoom || 1;
      const px = (v) => Math.round(v / z);
      return {
        open: w.classList.contains("open"),
        shifted: px(sr.left - wr.left),
        size: `${px(r.width)}x${px(r.height)}`,
        full: px(wr.height),
        right: px(wr.right - r.right),
        // ずらす行の外枠は画面の左右の端まで。マージ権のボタンは画面の右端に接する
        // 一覧の行は一覧の箱、作業中の枠の行は枠の箱（どちらも本文のフィールドの幅いっぱい）。3 列ではイシューの列
        edge: (() => {
          const pane = w.closest("#wmine") ?? document.getElementById("wpane") ?? document.getElementById("wcol"), left = pane.getBoundingClientRect().left + pane.clientLeft * z;
          return `${px(wr.left - left)}/${px(left + pane.clientWidth * z - merge.right)}`;
        })(),
        svg: `${Math.round((svg.width / z) * 100) / 100}x${Math.round((svg.height / z) * 100) / 100}`,
        // 「要検討」は丸の中に「?」、「検討」は会話のタグ（talk）と同じ吹き出し
        icon: btn.querySelector("svg").dataset.icon ?? "",
        // 形と字を縦に並べる
        stacked: text.getBoundingClientRect().top >= svg.bottom,
        font: `${cs.fontSize} ${cs.fontWeight}`,
        label: text.textContent,
        kind: KINDS.find((k) => btn.classList.contains(k)),
        // 行の後ろのボタンの並び（左から）
        all: [...w.querySelectorAll(":scope > .wswb")].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((b) => KINDS.find((k) => b.classList.contains(k))),
        colors: [cs.backgroundColor, cs.color],
        want: {
          add: [colorOf("--accent"), colorOf("--on-accent")], remove: [colorOf("--surface-2"), colorOf("--fg")], take: [colorOf("--warn"), colorOf("--on-accent")],
          later: [colorOf("--warn-soft"), colorOf("--warn")], review: [colorOf("--warn"), colorOf("--on-accent")], accept: [colorOf("--ok"), colorOf("--on-accent")], advance: [colorOf("--ok"), colorOf("--on-accent")],
        },
      };
    }, { n, sel });
    const LABEL = { add: "マージ権", remove: "外す", take: "引き継ぐ", later: "要検討", review: "検討", accept: "受け入れ", advance: "進める" };
    const ICON = { later: "ask", review: "talk", advance: "play", add: "key", remove: "key", take: "key" };
    if (ICON[kind] && s.icon !== ICON[kind]) wrong.push(`${key} のボタンの形が違う: ${s.icon}（${ICON[kind]}）`);
    const shift = -104 * buttons.length;
    if (!s.open || s.shifted !== shift) wrong.push(`${key} をずらしても開かない: ${s.open} ${s.shifted}（${shift}）`);
    if (s.all.length !== buttons.length || buttons.some((b, j) => b !== "*" && b !== s.all[j])) wrong.push(`${key} の後ろのボタンが違う: ${s.all.join()}（${buttons.join()}）`);
    if (s.size !== `104x${s.full}` || s.right !== right) wrong.push(`${key} のボタンの大きさか位置が違う: ${s.size}（行 ${s.full}）右 ${s.right}`);
    if (s.edge !== "0/0") wrong.push(`${key} のずらす行かボタンが画面の端に届いていない: ${s.edge}`);
    if (s.svg !== "20x20" || !s.stacked || s.font !== "12.5px 700") wrong.push(`${key} のボタンの形か字が違う: ${s.svg} ${s.stacked} ${s.font}`);
    if (s.kind !== kind || s.label !== LABEL[kind]) wrong.push(`${key} のボタンの中身が違う: ${s.kind} ${s.label}`);
    if (JSON.stringify(s.colors) !== JSON.stringify(s.want[kind])) wrong.push(`${key} のボタンの色が違う: ${s.colors.join(" / ")}`);
    await shoot(page, scene, `swipe-${kind}`);
    // 開いている行を押すと、issue を開かずに戻す
    const pages = page.context().pages().length;
    await page.click(slide);
    await page.waitForTimeout(300);
    if (await page.evaluate((n) => document.querySelector(`.wsw[data-swipe="${n}"]`).classList.contains("open"), n)) wrong.push(`${key} の開いた行を押しても戻らない`);
    if (page.context().pages().length !== pages) wrong.push(`${key} の開いた行を押すと issue を開く`);
  }
  if (swipes.length) {
    await page.evaluate(() => { for (const p of [document.getElementById("wpane"), document.getElementById("wcol"), document.getElementById("wmine")]) if (p) p.scrollTop = 0; });
    await page.waitForTimeout(100);
  }
  return wrong;
}

/**
 * イシューの一覧の上に固定する、表示中の人格の作業中（scene.mine）と、ほかの人格の作業中のまとまり。違う点を返す。
 * 枠は一覧（スクロールする箱）の外、そのすぐ上に置き、一覧をスクロールしても動かない。見出しの段は、キューのアイコン（プレイリスト）と「キュー（n）」と右端の「⌃」。
 * 行は一覧の行と同じ形で、頭のアイコンの代わりに順番の番号（丸、20px、地 --surface-2、字 --muted）。開いた形を -working に撮る。
 * 見出しの段を押すと折りたたみ（見出しの段だけにし、issue の番号を横に並べる。右端は「⌄」）、-working-folded に撮る。
 * 番号のバッジは、マージ権のある issue（scene.mine.merge）なら地 --accent・字 --on-accent、マージ権がなく着手している issue（scene.mine.hand）は枠 1.5px と字 --accent・地 --surface、
 * ほか（着手していない）は地 --surface-2・字 --fg で、高さはほかのバッジと同じ 22px。折りたたんだかは端末に覚え、読み直しても折りたたんだまま。
 * ほかの人格のまとまりは、一覧の閉じた PR の後、見出し「イシュー（n）」の前に「<絵文字> <名前> <件数>」の見出しを置いて並べる。
 */
async function mineChecks(page, scene) {
  const wrong = [];
  const want = scene.mine;
  const look = () => page.evaluate(() => {
    const colorOf = window.__color;
    const el = document.getElementById("wmine");
    if (!el) return null;
    const pane = document.getElementById("wpane") ?? document.getElementById("wcol");
    const head = document.getElementById("wmineFold");
    const items = [...document.querySelectorAll(".worksec .work > li")];
    const pos = [...el.querySelectorAll(".wpos > span")];
    return {
      outside: !pane.contains(el) && el.nextElementSibling === pane,
      top: Math.round(el.getBoundingClientRect().top),
      paneTop: Math.round(pane.getBoundingClientRect().top - el.getBoundingClientRect().bottom),
      head: [...head.querySelectorAll(".wmht, .wmchip")].map((c) => c.textContent).join(" "),
      expanded: head.getAttribute("aria-expanded"),
      queue: !!head.querySelector(".wmhi svg[data-icon='queue']"),
      chev: getComputedStyle(head.querySelector(".wmchev svg")).transform,
      chevRight: Math.round(el.getBoundingClientRect().right - head.querySelector(".wmchev").getBoundingClientRect().right),
      rows: [...el.querySelectorAll(".wrow .wn")].map((n) => n.textContent),
      pos: pos.map((s) => s.textContent),
      // 大きな画面ではコンソールを縮めて描くので、コンソールの px に直して測る
      posLook: pos.every((s) => { const r = s.getBoundingClientRect(), cs = getComputedStyle(s), z = document.documentElement.currentCSSZoom || 1; return Math.round(r.width / z) === 20 && Math.round(r.height / z) === 20 && cs.borderTopLeftRadius === "50%" && cs.backgroundColor === colorOf("--surface-2") && cs.color === colorOf("--muted"); }),
      chips: [...el.querySelectorAll(".wmchip")].map((c) => c.textContent),
      // バッジの色。マージ権があれば地 --accent・字 --on-accent、なければ枠 1.5px と字 --accent・地 --surface。アイコンは付けない
      // 枠の太さは画面の画素に丸められる（1 倍では 1px、0.875 倍では 1.14px）ので、1px 以上あるかだけを見る
      chipLook: [...el.querySelectorAll(".wmchip")].map((c) => {
        const cs = getComputedStyle(c);
        const merge = cs.backgroundColor === colorOf("--accent") && cs.color === colorOf("--on-accent");
        const hand = cs.backgroundColor === colorOf("--surface") && cs.color === colorOf("--accent") && cs.borderTopColor === colorOf("--accent") && parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopStyle === "solid";
        // 着手していないバッジは地 --surface-2、字 --fg で、高さはほかのバッジと同じ 22px（コンソールの px に直して測る）
        const z = document.documentElement.currentCSSZoom || 1;
        const idle = cs.backgroundColor === colorOf("--surface-2") && cs.color === colorOf("--fg") && Math.round(c.getBoundingClientRect().height / z) === 22;
        return `${c.textContent}:${merge ? "merge" : hand ? "hand" : idle ? "idle" : `? ${cs.backgroundColor} ${cs.color} ${cs.borderTopWidth} ${cs.borderTopColor}`}${c.querySelector("svg") ? " svg" : ""}`;
      }),
      list: !!el.querySelector(".work"),
      saved: localStorage.getItem("den-working-folded"),
      groups: items.filter((li) => li.classList.contains("wqhead")).map((li) => [...li.children].map((c) => c.textContent).join(" ")),
      // ほかの人格のまとまりは、閉じた PR の後、見出し「イシュー」の前
      order: items.map((li) => li.classList.contains("wqhead") ? "q" : li.dataset.k === "now" ? "now" : li.dataset.k?.[0]).join(""),
      now: items.find((li) => li.dataset.k === "now")?.textContent.trim() ?? null,
    };
  });
  let s = await look();
  if (!s) return ["作業中の枠がない"];
  if (!s.outside || s.paneTop !== 0) wrong.push(`作業中の枠が一覧の外、そのすぐ上にない: ${JSON.stringify(s)}`);
  const ids = want.ids;
  if (s.head !== `キュー（${ids.length}）` || s.expanded !== "true" || !s.queue) wrong.push(`見出しの段が違う: ${s.head} ${s.expanded} ${s.queue}`);
  if (s.chev === "none" || s.chevRight > 20) wrong.push(`見出しの段の右端に「⌃」がない: ${s.chev} ${s.chevRight}`);
  if (s.rows.join() !== want.rows.join()) wrong.push(`作業中の行が違う: ${s.rows.join()}`);
  if (s.pos.join() !== Array.from({ length: s.pos.length }, (_, i) => String(i + 1)).join() || !s.pos.length || !s.posLook) wrong.push(`順番の番号が違う: ${s.pos.join()} ${s.posLook}`);
  if (s.groups.join("|") !== want.groups.join("|")) wrong.push(`ほかの人格のまとまりが違う: ${s.groups.join("|")}`);
  if (!/^c*(q[ip]+)+now/.test(s.order)) wrong.push(`ほかの人格のまとまりの位置が違う: ${s.order}`);
  if (s.now !== `イシュー（${want.issues}）`) wrong.push(`見出し「イシュー」が違う: ${s.now}`);
  // 一覧をスクロールしても、枠は動かない
  await page.evaluate(() => { const p = document.getElementById("wpane") ?? document.getElementById("wcol"); p.scrollTop = 120; });
  await page.waitForTimeout(150);
  const moved = await look();
  if (moved.top !== s.top) wrong.push(`一覧をスクロールすると枠が動く: ${s.top} → ${moved.top}`);
  await page.evaluate(() => { const p = document.getElementById("wpane") ?? document.getElementById("wcol"); p.scrollTop = 0; });
  await page.waitForTimeout(150);
  await shoot(page, scene, "working");
  // 見出しの段を押すと折りたたむ。読み直しても折りたたんだまま
  await page.click("#wmineFold");
  await page.waitForTimeout(100);
  s = await look();
  if (s.list || s.expanded !== "false" || s.chips.join(" ") !== ids.join(" ") || s.saved !== "true") wrong.push(`折りたたんだ形が違う: ${JSON.stringify({ list: s.list, expanded: s.expanded, chips: s.chips, saved: s.saved })}`);
  if (s.head !== `キュー（${ids.length}） ${ids.join(" ")}` || s.chev !== "none") wrong.push(`折りたたんだ見出しの段が違う: ${s.head} ${s.chev}`);
  const chipWant = ids.map((n) => `${n}:${want.merge.includes(n) ? "merge" : want.hand.includes(n) ? "hand" : "idle"}`);
  if (s.chipLook.join(" ") !== chipWant.join(" ")) wrong.push(`折りたたんだ番号の札の色が違う: ${s.chipLook.join(" ")}（見込み ${chipWant.join(" ")}）`);
  await shoot(page, scene, "working-folded");
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#wmine");
  s = await look();
  if (s.list || s.expanded !== "false") wrong.push("読み直すと折りたたんだ形が開く");
  await page.click("#wmineFold");
  await page.waitForTimeout(100);
  s = await look();
  if (!s.list || s.saved !== "false") wrong.push(`開き直せない: ${s.list} ${s.saved}`);
  return wrong;
}

/**
 * イシューのタブのたためる見出し（scene.folds が "default" の場面）。違う点を返す。
 * 初めは「要検討」を開き、「外から」と「イシューなし PR」をたたむ。見出しの並びは「イシュー」「要検討」「外から」「イシューなし PR」。
 * たためる見出しは行全体のボタン（高さ 40px 以上、12.5px、--muted）で、字の前の「›」（14px、字との間 6px）は開くと下、たたむと右を向く。件数はたたんでも出し、たたんだ見出しの下にも区切り線を引く。
 * 「外から」と「イシューなし PR」を押して開き（-open で撮る。一番下まで送って -open-bottom）、読み直しても開いたまま全部の行（scene.foldRows）が並ぶ。
 * キー（Enter）でも開け閉めできる。アドレスから選んだ PR（#98）がたたんだまとまりにあれば、そのまとまりを開いて覚える。最後に押し直してたたみ、読み直して初めの形に戻す（この後に撮る画像は初めの形）。
 */
async function foldChecks(page, scene) {
  const wrong = [];
  const look = () => page.evaluate(() => {
    const colorOf = window.__color;
    const items = [...document.querySelectorAll(".worksec .work > li")];
    const heads = items.filter((li) => li.classList.contains("wfold"));
    const dirOf = (svg) => {
      const t = svg ? getComputedStyle(svg).transform : null;
      if (!t) return null;
      if (t === "none") return "down";
      const [a, b] = t.slice(t.indexOf("(") + 1).split(",").map(Number);
      return Math.round(a) === 1 && Math.round(b) === 0 ? "down" : Math.round(a) === 0 && Math.round(b) === -1 ? "right" : t;
    };
    return {
      rows: [...document.querySelectorAll(".worksec .wrow .wn")].filter((n) => !n.closest(".wprs")).map((n) => n.textContent),
      all: [...document.querySelectorAll(".worksec .wrow .wn")].map((n) => n.textContent),
      order: items.filter((li) => li.classList.contains("whead")).map((li) => li.dataset.k),
      heads: Object.fromEntries(heads.map((li) => {
        const b = li.querySelector(":scope > button.wfoldb");
        const svg = li.querySelector(".wfchev svg");
        const r = b?.getBoundingClientRect(), lr = li.getBoundingClientRect(), sr = svg?.getBoundingClientRect(), tr = li.querySelector(".wfht")?.getBoundingClientRect();
        const s = b && getComputedStyle(b);
        const next = li.nextElementSibling;
        return [li.dataset.k, {
          text: li.textContent.trim(),
          expanded: b?.getAttribute("aria-expanded") ?? null,
          dir: dirOf(svg),
          full: !!r && Math.abs(r.left - lr.left) < 1 && Math.abs(r.right - lr.right) < 1 && r.height >= 40,
          chev: !!sr && !!tr && sr.width === 14 && Math.round(tr.left - sr.right) === 6,
          look: !!s && s.fontSize === "12.5px" && s.color === colorOf("--muted"),
          // 次の行の上の線。一番下の見出しは、見出しの下の線
          line: next ? getComputedStyle(next).borderTopWidth === "1px" : getComputedStyle(li).borderBottomWidth === "1px",
        }];
      })),
      saved: localStorage.getItem("den-work-folds:den"),
      focused: document.activeElement?.dataset?.workFold ?? null,
    };
  });
  const TEXT = { later: "要検討", ext: "外から", loose: "イシューなし PR" };
  /** 見出しが、たたんだ形（folded の k）と開いた形の期待どおりか。 */
  const expect = (l, folded, when) => {
    if (l.order.join() !== "now,later,ext,loose") wrong.push(`${when}: 見出しの並びが違う: ${l.order.join()}`);
    for (const [k, text] of Object.entries(TEXT)) {
      const h = l.heads[k];
      if (!h) { wrong.push(`${when}: 見出し「${text}」がない（たためない）`); continue; }
      const f = folded.includes(k);
      if (h.text !== `${text}（2）`) wrong.push(`${when}: 見出しの字が違う: ${h.text}`);
      if (h.expanded !== String(!f)) wrong.push(`${when}: 「${text}」の aria-expanded が違う: ${h.expanded}`);
      if (h.dir !== (f ? "right" : "down")) wrong.push(`${when}: 「${text}」の「›」の向きが違う: ${h.dir}`);
      if (!h.full) wrong.push(`${when}: 「${text}」の見出しが行全体のボタン（高さ 40px 以上）でない`);
      if (!h.chev) wrong.push(`${when}: 「${text}」の「›」が 14px でないか、字との間が 6px でない`);
      if (!h.look) wrong.push(`${when}: 「${text}」の見出しの字が 12.5px の --muted でない`);
      if (f && !h.line) wrong.push(`${when}: たたんだ「${text}」の下に区切り線がない`);
    }
  };
  // 押した見出しに乗ったカーソル（:hover は --fg）を逃がしてから見る
  const settle = async () => { await moveAway(page); await page.waitForTimeout(300); };
  const reload = async () => {
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.waitForFunction(() => document.querySelectorAll(".worksec .wfold").length === 3);
    await settle();
  };
  let l = await look();
  expect(l, ["ext", "loose"], "初め");
  if (l.all.join() !== scene.work.join()) wrong.push(`初め: 行が違う: ${l.all.join()}`);
  // 押して開く
  await page.click('[data-work-fold="ext"]');
  await page.click('[data-work-fold="loose"]');
  await settle();
  l = await look();
  expect(l, [], "開いた後");
  if (l.all.join() !== scene.foldRows.join()) wrong.push(`開いた後: 行が違う: ${l.all.join()}`);
  if (l.focused !== "loose") wrong.push(`押した見出しからフォーカスが外れる: ${l.focused}`);
  if (l.saved !== JSON.stringify({ later: false, ext: false, loose: false })) wrong.push(`開け閉めを覚えていない: ${l.saved}`);
  await page.evaluate(() => { document.activeElement?.blur(); document.getElementById("wpane").scrollTop = 0; });
  await shoot(page, scene, "open");
  await page.evaluate(() => { const p = document.getElementById("wpane"); p.scrollTop = p.scrollHeight; });
  await settle();
  await shoot(page, scene, "open-bottom");
  // 読み直しても開いたまま
  await reload();
  l = await look();
  expect(l, [], "開いて読み直した後");
  if (l.all.join() !== scene.foldRows.join()) wrong.push(`開いて読み直した後: 行が違う: ${l.all.join()}`);
  // キーでもたたむ・開く
  await page.focus('[data-work-fold="later"]');
  await page.keyboard.press("Enter");
  await settle();
  l = await look();
  if (l.heads.later?.expanded !== "false" || l.rows.some((n) => ["#90", "#74"].includes(n))) wrong.push(`Enter で「要検討」をたためない: ${l.rows.join()}`);
  await page.keyboard.press("Enter");
  await settle();
  l = await look();
  if (l.heads.later?.expanded !== "true" || !l.rows.includes("#90")) wrong.push(`Enter で「要検討」を開けない: ${l.rows.join()}`);
  // 押し直してたたみ、読み直しても初めの形
  await page.click('[data-work-fold="ext"]');
  await page.click('[data-work-fold="loose"]');
  await reload();
  l = await look();
  expect(l, ["ext", "loose"], "たたみ直して読み直した後");
  if (l.all.join() !== scene.work.join()) wrong.push(`たたみ直して読み直した後: 行が違う: ${l.all.join()}`);
  if (l.saved !== JSON.stringify({ later: false, ext: true, loose: true })) wrong.push(`たたんだのを覚えていない: ${l.saved}`);
  // アドレスから、たたんだ「イシューなし PR」の #98 を選んで開く。イシューの詳細から「‹」で一覧に戻ると、そのまとまりを開いて選んだ行を見せ、開いた形を覚える
  const url = new URL(page.url());
  await page.goto(`${url.origin}${url.pathname}?view=issue&issue=98`, { waitUntil: "load" });
  await page.waitForSelector("#backBtn");
  await page.click("#backBtn");
  await page.waitForSelector(".worksec .wfold");
  await settle();
  l = await look();
  // 1 列は一覧と詳細を並べないので、行のマーク（.sel）は付かない。選んだ行が見えることを見る
  if (l.heads.loose?.expanded !== "true" || !l.all.includes("#98")) wrong.push(`選んだ PR のあるまとまりを開かない: ${l.heads.loose?.expanded} ${l.all.join()}`);
  if (l.heads.ext?.expanded !== "false") wrong.push("選んだ PR のないまとまりまで開いた");
  if (l.saved !== JSON.stringify({ later: false, ext: true, loose: false })) wrong.push(`選んだ PR で開いた形を覚えていない: ${l.saved}`);
  // 同じ PR を選んだまま、人がたたみ直したらたたんだまま
  await page.click('[data-work-fold="loose"]');
  await settle();
  l = await look();
  if (l.heads.loose?.expanded !== "false") wrong.push("選んだ PR のあるまとまりを、人がたたみ直せない");
  // 初めの形に戻して読み直す（この後に撮る画像は初めの形）
  await page.goto(`${url.origin}${url.pathname}${url.search}`, { waitUntil: "load" });
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.waitForFunction(() => document.querySelectorAll(".worksec .wfold").length === 3);
  await settle();
  l = await look();
  if (l.all.join() !== scene.work.join()) wrong.push(`初めの形に戻した後: 行が違う: ${l.all.join()}`);
  await page.evaluate(() => { document.activeElement?.blur(); document.getElementById("wpane").scrollTop = 0; });
  return wrong;
}

/**
 * イシューのタブの「要検討」のまとまり。違う点を返す。
 * フラグのある issue（scene.later）は、イシューの下（「外から」「イシューなし PR」の上）の見出し「要検討（n）」の下に並び、meta 行の頭にバッジを出す。内容（下に並べた PR も）はイシューの行と同じく薄くしない。
 * 見出しは 12.5px の --muted で、左右の余白は行の内容に揃える。バッジは丸の中に「?」の形 12px と字 12.5px、地 --surface-2、字 --muted、角丸いっぱい。
 */
async function laterChecks(page, scene) {
  const wrong = [];
  const l = await page.evaluate(() => {
    const colorOf = window.__color;
    const items = [...document.querySelectorAll(".worksec .work > li")];
    const head = items.findIndex((li) => li.classList.contains("whead") && li.dataset.k === "later");
    // 「要検討」のまとまりは、次の見出し（「外から」か「イシューなし PR」）の手前まで
    const next = items.findIndex((li, k) => k > head && li.classList.contains("whead"));
    const later = items.filter((li) => li.classList.contains("later"));
    const sec = document.querySelector(".worksec").getBoundingClientRect();
    const h = head < 0 ? null : items[head];
    // たためる見出しは行全体のボタン（.wfoldb）。字の前に「›」を置く
    const b = h && (h.querySelector(".wfoldb") ?? h);
    const chev = h && h.querySelector(".wfchev svg")?.getBoundingClientRect();
    const hs = b && getComputedStyle(b);
    const row = document.querySelector(".worksec .work > li[data-k^='i'] .wrow");
    return {
      later: later.map((li) => li.querySelector(".wn").textContent),
      // 見出しの下に、フラグのある issue だけが並ぶ
      after: head < 0 ? [] : items.slice(head + 1, next < 0 ? undefined : next).map((li) => li.classList.contains("later")),
      before: head < 0 ? [] : items.slice(0, head).some((li) => li.classList.contains("later")),
      head: h && {
        text: h.textContent.trim(),
        font: hs.fontSize,
        color: hs.color === colorOf("--muted"),
        // 「›」の左端は行の内容（アイコン）の左端に揃える
        left: chev ? Math.round(chev.left - sec.left) : null,
        // 見出しの右の余白は、行の右端（↗ のリンク、なければ行のボタン）の右の余白と同じ
        pad: hs.paddingRight === getComputedStyle(row.querySelector(":scope > .ext") ?? row.querySelector(".wopen")).paddingRight,
      },
      nested: later.flatMap((li) => [...li.querySelectorAll(".wprs .wn")].map((n) => n.textContent)),
      // 「要検討」の行（下に並べた PR も）は、イシューの行と同じく薄くしない
      plain: items.filter((li) => !li.classList.contains("ext")).every((li) => [...li.querySelectorAll(".wrow > *")].every((c) => getComputedStyle(c).opacity === "1")),
      badges: [...document.querySelectorAll(".worksec .wlater")].map((b) => {
        const s = getComputedStyle(b), svg = b.querySelector("svg")?.getBoundingClientRect();
        return {
          key: b.closest("li").querySelector(".wn").textContent,
          head: b.parentElement.matches(".wm") && b.parentElement.firstElementChild === b,
          look: b.textContent.trim() === "要検討" && s.fontSize === "12.5px" && s.borderTopLeftRadius === "999px" && !!svg && svg.width === 12 && svg.height === 12 && b.querySelector("svg").dataset.icon === "ask"
            && s.backgroundColor === colorOf("--surface-2") && s.color === colorOf("--muted"),
        };
      }),
    };
  });
  const want = scene.later ?? [];
  if (l.later.join() !== want.join()) wrong.push(`「要検討」の行が違う: ${l.later.join()}`);
  if (!want.length) {
    if (l.head) wrong.push("印がないのに見出し「要検討」がある");
    return wrong;
  }
  if (!l.head) return [...wrong, "見出し「要検討」がない"];
  if (l.head.text !== `要検討（${want.length}）` || l.head.font !== "12.5px" || !l.head.color) wrong.push(`見出しが違う: ${JSON.stringify(l.head)}`);
  if (l.head.left === null || Math.abs(l.head.left) > 1 || !l.head.pad) wrong.push(`見出しの左右の余白が行の中身に揃っていない: ${JSON.stringify(l.head)}`);
  if (l.before || !l.after.every(Boolean)) wrong.push("見出しの下に印のある issue だけがまとまっていない");
  if (!l.plain) wrong.push("「要検討」かイシューの行が薄くなっている（「外から」の行だけを薄くする）");
  if (l.nested.join() !== (scene.laterNested ?? []).join()) wrong.push(`印のある issue の下の PR が違う: ${l.nested.join()}`);
  if (l.badges.map((b) => b.key).join() !== want.join()) wrong.push(`「要検討」の札が違う: ${l.badges.map((b) => b.key).join()}`);
  if (!l.badges.every((b) => b.head)) wrong.push("「要検討」の札が meta 行の頭にない");
  if (!l.badges.every((b) => b.look)) wrong.push("「要検討」の札の形か色が違う");
  return wrong;
}

/**
 * イシューのタブの「外から」のまとまり。違う点を返す。
 * 「外から」の issue（scene.external。番号 → 立てた人）は、「要検討」の下、「イシューなし PR」の上の見出し「外から（n）」の下に並び、
 * meta 行の頭にバッジ「外から」（扉に入る矢印 12px、「要検討」のバッジと同じ形と色）、その後に「<立てた人> · <時間>」を出し、内容を不透明度 .55 にする。マージ権のバッジは出さない。
 */
async function externalChecks(page, scene) {
  const wrong = [];
  const x = await page.evaluate(() => {
    const colorOf = window.__color;
    const items = [...document.querySelectorAll(".worksec .work > li")];
    const head = items.findIndex((li) => li.classList.contains("whead") && li.dataset.k === "ext");
    // 「外から」のまとまりは、次の見出し（「イシューなし PR」）の手前まで
    const next = items.findIndex((li, k) => k > head && li.classList.contains("whead"));
    const rows = items.filter((li) => li.classList.contains("ext"));
    return {
      rows: rows.map((li) => li.querySelector(".wn").textContent),
      head: head < 0 ? null : items[head].textContent.trim(),
      // 見出しの下（次の見出しまで）に「外から」の行だけが並び、その後は「イシューなし PR」だけ
      last: head >= 0 && items.slice(head + 1, next < 0 ? undefined : next).every((li) => li.classList.contains("ext")) && !items.slice(0, head).some((li) => li.classList.contains("ext"))
        && (next < 0 || items[next].dataset.k === "loose"),
      // 「要検討」の見出しより下
      below: head < 0 || items.findIndex((li) => li.dataset.k === "later") < head,
      dim: rows.every((li) => [...li.querySelectorAll(".wrow > *")].every((c) => getComputedStyle(c).opacity === "0.55")),
      meta: Object.fromEntries(rows.map((li) => {
        const wm = li.querySelector(".wm");
        const b = wm.firstElementChild, s = getComputedStyle(b), svg = b.querySelector("svg")?.getBoundingClientRect();
        const look = b.matches(".wkey.wext") && b.textContent.trim() === "外から" && s.fontSize === "12.5px" && s.borderTopLeftRadius === "999px" && !!svg && svg.width === 12 && svg.height === 12
          && s.backgroundColor === colorOf("--surface-2") && s.color === colorOf("--muted");
        return [li.querySelector(".wn").textContent, { look, text: [...wm.children].slice(1).map((c) => c.textContent.trim()).join(" "), keys: li.querySelectorAll(".wwho [data-icon='key'], .wwho.merge, .wswb[data-swipe-act]").length }];
      })),
      // 「要検討」の行にも、マージ権のバッジとボタンを出さない
      laterKeys: items.filter((li) => li.classList.contains("later")).reduce((n, li) => n + li.querySelectorAll(".wwho [data-icon='key'], .wwho.merge, .wswb[data-swipe-act]").length, 0),
    };
  });
  if (x.laterKeys) wrong.push(`「要検討」の行にマージ権の札かボタンがある: ${x.laterKeys}`);
  const want = scene.external ?? {};
  const keys = Object.keys(want);
  if (x.rows.join() !== keys.join()) wrong.push(`「外から」の行が違う: ${x.rows.join()}`);
  if (!keys.length) {
    if (x.head) wrong.push("「外から」がないのに見出し「外から」がある");
    return wrong;
  }
  if (x.head !== `外から（${keys.length}）`) wrong.push(`見出し「外から」が違う: ${x.head}`);
  if (!x.last || !x.below) wrong.push("「外から」のまとまりが「要検討」と「イシューなし PR」の間にない");
  if (!x.dim) wrong.push("「外から」の行が不透明度 .55 になっていない");
  for (const [k, by] of Object.entries(want)) {
    const m = x.meta[k];
    if (!m) continue;
    if (!m.look) wrong.push(`${k} の札「外から」が meta 行の頭にないか、形か色が違う`);
    if (!new RegExp(`^${by} · \\S+$`).test(m.text)) wrong.push(`${k} の立てた人と時間が違う: ${m.text}`);
    if (m.keys) wrong.push(`${k} にマージ権の札かボタンがある`);
  }
  return wrong;
}

/**
 * 「外から」の行（scene.acceptOp）をずらして「受け入れ」を押す。accept_issue を呼び、行が Ready のまとまりへ移る（list_work を読み直しても）。違う点を返す。
 */
async function acceptOperate(page, scene) {
  const wrong = [];
  const n = scene.acceptOp.slice(1);
  const slide = `.wsw[data-swipe="${n}"] > .wslide`;
  await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), slide);
  await page.waitForTimeout(100);
  const box = await page.locator(slide).boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 20, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width - 20 - i * 25, y);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.click(`.wsw[data-swipe="${n}"] [data-accept-act]`);
  await page.waitForTimeout(300);
  // den が答えた後の list_work を読み直しても、Ready のまま
  await page.evaluate(() => window.__poll("list_work"));
  await page.waitForTimeout(300);
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "accept_issue").map((c) => c.input));
  if (JSON.stringify(calls) !== JSON.stringify([{ repo: scene.scope.split("--")[0], issue: Number(n) }])) wrong.push(`accept_issue の呼び方が違う: ${JSON.stringify(calls)}`);
  const s = await page.evaluate((n) => {
    const items = [...document.querySelectorAll(".worksec .work > li")];
    const li = items.find((l) => l.dataset.k === `i${n}`);
    // 「要検討」か「外から」の見出し（その前がイシュー）
    const head = items.findIndex((l) => l.classList.contains("whead") && l.dataset.k !== "now");
    return { index: items.indexOf(li), head, cls: li.className, ext: items.find((l) => l.dataset.k === "ext")?.textContent.trim() ?? null, badge: !!li.querySelector(".wext"), open: li.querySelector(".wsw").classList.contains("open") };
  }, n);
  if (s.index > s.head || s.cls !== "" || s.badge) wrong.push(`受け入れた行が Ready へ移らない: ${JSON.stringify(s)}`);
  const left = Object.keys(scene.external ?? {}).length - 1;
  if (s.ext !== (left ? `外から（${left}）` : null)) wrong.push(`受け入れた後の見出し「外から」が違う: ${s.ext}`);
  if (s.open) wrong.push("受け入れた後も行が開いている");
  await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), `.wsw[data-swipe="${n}"]`);
  await page.waitForTimeout(100);
  await shoot(page, scene, "accepted");
  await page.evaluate(() => { const p = document.getElementById("wpane"); if (p) p.scrollTop = 0; });
  return wrong;
}

/** 見出しのバーの人格のメニューの、自分の操作（オンにする・オフにするなど）の項目。「ひと眠り」は頼むだけなので数えない（napChecks）。 */
const OWN = '#personaMenu [data-act]:not([data-act="ask_nap"])';

/**
 * 見出しのバーの人格のメニューが閉じていれば開き、自分の操作の項目（act を付けるとその操作の項目）の選択子を sel で返す。
 * 項目を押すとメニューは閉じる。使い終わったら close で、開いたままならメニューを閉じる。
 */
async function ownButton(page, act) {
  if (await page.evaluate(() => document.getElementById("personaMenu").hidden)) {
    await page.click("#personaPick");
    await page.waitForSelector("#personaMenu:not([hidden])");
  }
  const close = async () => {
    if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) await page.click("#personaPick");
  };
  return { sel: act ? `#pact-${act}` : OWN, close };
}

/** set_merge を呼んで終わるまで待つ。 */
async function settleMerge(page) {
  await page.waitForFunction(() => !document.querySelector("#mergePick[aria-busy], .mseg[aria-busy]"));
}

/** マージ権を撮った後に操作して確かめる。違う点を返す。 */
async function mergeOperate(page, scene, context) {
  const wrong = [];
  const op = scene.mergeOp;
  const id = scene.scope;
  // 1 列では、イシューのタブの見出しのバーの「⚿ なし ⌄」のメニューから選ぶ。メニューは選んでも開いたまま
  await openMergeMenu(page);
  if (op === "toIssues") {
    // 「イシュー」に切り替えるときは、空の指定で送る。バッジは出さない
    await page.click("#mmenu-issues");
    await settleMerge(page);
    const s = await mergeState(page);
    if (JSON.stringify(await mergeCalls(page)) !== JSON.stringify([{ id, mode: "issues", issues: [] }])) wrong.push(`「イシュー」の送り方が違う: ${JSON.stringify(await mergeCalls(page))}`);
    if (s.pressed !== "イシュー" || s.count !== null) wrong.push(`「イシュー」に切り替わらないか、空なのに札がある: ${s.pressed} ${s.count}`);
    if (s.focused !== "mmenu-issues") wrong.push(`押したボタンからフォーカスが外れる: ${s.focused}`);
    // 同じ値は送らない
    await page.click("#mmenu-issues");
    if ((await mergeCalls(page)).length !== 1) wrong.push("同じ値でも送っている");
  }
  if (op === "toNone") {
    // 呼んでいる間は押した値を出し、切り替えを押せなくする（aria-disabled）。フォーカスは押したボタンに残る。終わったら返ってきた値を出す
    await page.click("#mmenu-none");
    let s = await mergeState(page);
    if (s.pressed !== "なし" || !s.disabled.every(Boolean) || s.native) wrong.push(`呼んでいる間の表示が違う: ${s.pressed} ${s.disabled.join()} ${s.native}`);
    if (s.focused !== "mmenu-none") wrong.push(`呼んでいる間に押したボタンからフォーカスが外れる: ${s.focused}`);
    // 呼んでいる間にほかを押しても送らない（Playwright は aria-disabled の部品を押せるまで待つので、force で押す）
    await page.click("#mmenu-all", { force: true });
    if ((await mergeCalls(page)).length !== 1 || (await mergeState(page)).pressed !== "なし") wrong.push("呼んでいる間に押すと送る");
    await settleMerge(page);
    s = await mergeState(page);
    if (JSON.stringify(await mergeCalls(page)) !== JSON.stringify([{ id, mode: "none", issues: [] }])) wrong.push(`「なし」の送り方が違う: ${JSON.stringify(await mergeCalls(page))}`);
    if (s.pressed !== "なし" || s.note !== null || s.disabled.some(Boolean)) wrong.push(`終わった後の表示が違う: ${s.pressed} ${s.note}`);
    // 最後に押したのは、呼んでいる間の「すべて」
    if (s.focused !== "mmenu-all") wrong.push(`押したボタンからフォーカスが外れる: ${s.focused}`);
    // 成功の後は読み直さない（den が変わった一覧を送る）
    const after = await page.evaluate(() => {
      const at = window.__calls.findIndex((c) => c.tool === "set_merge");
      return window.__calls.slice(at + 1).map((c) => c.tool);
    });
    if (after.some((t) => !t.startsWith("push:")) || !after.includes("push:personas")) wrong.push(`成功の後の届き方が違う: ${after.join()}`);
  }
  if (op === "conflict") {
    // 失敗したら元の値に戻し、理由を行に出す。理由は次に押したときに消す
    const before = (await mergeState(page)).pressed;
    await page.click("#mmenu-all");
    await settleMerge(page);
    const s = await mergeState(page);
    if (s.pressed !== before) wrong.push(`失敗した後に元の値に戻らない: ${s.pressed}`);
    if (s.error !== scene.mergeErrorText) wrong.push(`失敗の理由が違う: ${s.error}`);
    const color = await page.evaluate(() => getComputedStyle(document.querySelector(".merr")).color === window.__color("--crit"));
    if (!color) wrong.push("失敗の理由が --crit でない");
    await shoot(page, scene, "failed");
    // 失敗しても読み直さない（den で変わっていれば、den が送る）
    const after = await page.evaluate(() => {
      const at = window.__calls.findIndex((c) => c.tool === "set_merge");
      return window.__calls.slice(at + 1).map((c) => c.tool);
    });
    if (after.some((t) => !t.startsWith("push:"))) wrong.push(`失敗の後にツールを呼んだ: ${after.join()}`);
    wrong.push(...(await toastChecks(page)));
    // 通知の確かめで外を押してメニューが閉じたので、開き直す
    await openMergeMenu(page);
    await page.click(`#mmenu-${scene.merge.mode}`);
    if ((await mergeState(page)).error !== null) wrong.push("次に押しても失敗の理由が消えない");
  }
  if (op === "lock") {
    // 同じ人格でほかの操作（オフにする）をしている間は、切り替えも、ずらして出すボタンも押せない（aria-disabled）
    // 人格のメニューでオフにする（押すとメニューは閉じる）
    const own = await ownButton(page, "turn_off");
    await page.click(own.sel);
    await own.close();
    // この人格が受け持つ作業中の行（固定の枠）のマージ権のボタン
    const locked = () => page.evaluate(() => [...document.querySelectorAll("#wmine [data-swipe-act]")].map((b) => b.getAttribute("aria-disabled") === "true"));
    let s = await mergeState(page);
    const swipes = await locked();
    if (!s.disabled.every(Boolean) || !swipes.length || !swipes.every(Boolean) || s.native) wrong.push(`ほかの操作の間も押せる: ${s.disabled.join()} ${swipes.join()} ${s.native}`);
    // 押しても送らない（Playwright は aria-disabled の部品を押せるまで待つので、force で押す）
    await page.click("#msw-54", { force: true });
    if ((await mergeCalls(page)).length) wrong.push("ほかの操作の間に、ずらして出すボタンで送った");
    await page.waitForFunction(() => !document.querySelector('#mergeMenu button[aria-disabled="true"]'));
    s = await mergeState(page);
    if (s.disabled.some(Boolean) || (await locked()).some(Boolean)) wrong.push(`ほかの操作の後も押せない: ${s.disabled.join()}`);
  }
  if (op === "restart") {
    // den が起動し直したら（daemon.started_at が変わったら）、リビジョンが前より小さくても den の値を当てる
    await page.click("#mmenu-all");
    await settleMerge(page);
    await page.evaluate(() => window.__keepList());
    await page.evaluate(() => window.__denRestart());
    await page.evaluate(() => window.__poll());
    await page.waitForTimeout(50);
    const s = await mergeState(page);
    if (s.pressed !== "なし") wrong.push(`起動し直した den の値を当てていない: ${s.pressed}`);
    // 起動し直す前の den の一覧が後から届いても（キャッシュから）、古い値には戻さない
    await page.evaluate(() => window.__sendKept());
    await page.waitForTimeout(50);
    if ((await mergeState(page)).pressed !== "なし") wrong.push("起動し直す前の den の一覧で古い値に戻った");
    // 起動し直した後も、リビジョンの比べ方は続く
    await page.click("#mmenu-issues");
    await settleMerge(page);
    if ((await mergeState(page)).pressed !== "イシュー") wrong.push("起動し直した後に変えられない");
    await page.evaluate(() => window.__poll());
    await page.waitForTimeout(50);
    if ((await mergeState(page)).pressed !== "イシュー") wrong.push("起動し直した後の変更が戻った");
  }
  if (op === "stale") {
    // 変更の前に den が返した結果が、変更の後に（新しい cache.storedAt で）届いても、rev が小さいのでマージ権は戻さない
    await page.evaluate(() => window.__poll());
    const old = await page.evaluate(() => window.__held.length);
    if (old !== 2) wrong.push(`定期の問い合わせを止められていない: ${old}`);
    await page.click("#mmenu-all");
    await settleMerge(page);
    await page.evaluate((n) => window.__release(n), old);
    await page.waitForTimeout(50);
    let s = await mergeState(page);
    if (s.pressed !== "すべて") wrong.push(`変更の前の問い合わせで戻った: ${s.pressed}`);
    await shoot(page, scene, "after");
    // 変更の後に den が返した値は当てる（den が直後に「なし」に戻した）
    await page.evaluate((id) => window.__denMerge(id, { mode: "none", issues: [] }), id);
    if ((await page.evaluate(() => window.__held.length)) !== 2) wrong.push("成功の後に一覧と詳細を読み直していない");
    await page.evaluate(() => window.__release(undefined, true));
    await page.waitForTimeout(50);
    s = await mergeState(page);
    if (s.pressed !== "なし") wrong.push(`変更の後の問い合わせの値を当てていない: ${s.pressed}`);
  }
  return wrong;
}

/**
 * 入力フィールドに打っている途中で、フォーカスが外れず、打った文字が続けて入るか。違う点を返す。
 * 打っても入力フィールドが作り直されないこと、途中で一覧が届いて描き直しても、フォーカスとカーソルの位置が残ることを確かめる。
 */
async function typingChecks(page, selector, name) {
  const wrong = [];
  await page.focus(selector);
  await page.evaluate((sel) => { document.querySelector(sel).dataset.mark = "1"; }, selector);
  await page.keyboard.type("テス");
  if ((await page.evaluate((sel) => document.querySelector(sel).dataset.mark ?? null, selector)) !== "1") wrong.push(`${name}: 打つと入力欄が作り直される`);
  // 打っている途中に一覧が届く（定期の問い合わせ）
  await page.evaluate(() => window.__poll());
  await page.waitForTimeout(50);
  await page.keyboard.type("ト担当");
  const s = await page.evaluate((sel) => ({ focused: document.activeElement?.matches(sel) ?? false, value: document.querySelector(sel).value }), selector);
  if (!s.focused) wrong.push(`${name}: 打っている途中にフォーカスが外れる`);
  if (s.value !== "テスト担当") wrong.push(`${name}: 打った文字が続けて入らない: ${s.value}`);
  wrong.push(...(await composingChecks(page, selector, name)));
  return wrong;
}

/**
 * 変換中（compositionstart〜compositionend の間）に描き直しが来ても、入力フィールドの要素が置き換わらず、未確定の文字が残らないか。違う点を返す。
 * IME は CDP の Input.imeSetComposition（未確定の文字）と Input.insertText（確定）で代わりに打つ。
 */
async function composingChecks(page, selector, name) {
  const wrong = [];
  const cdp = await page.context().newCDPSession(page);
  const before = await page.evaluate((sel) => {
    if (!window.__ime) for (const type of ["compositionstart", "compositionend"]) document.addEventListener(type, (e) => window.__ime.push(e.type));
    window.__ime = [];
    return document.querySelector(sel).value;
  }, selector);
  // 変換の途中で、一覧が 2 度届く（定期の問い合わせ）
  for (const text of ["か", "かいは"]) {
    await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await page.evaluate(() => window.__poll());
    await page.waitForTimeout(50);
  }
  if ((await page.evaluate((sel) => document.querySelector(sel)?.dataset.mark ?? null, selector)) !== "1") wrong.push(`${name}: 変換中の描き直しで入力欄が作り直される`);
  await cdp.send("Input.imeSetComposition", { text: "かいはつ", selectionStart: 4, selectionEnd: 4 });
  await cdp.send("Input.insertText", { text: "開発" });
  await page.waitForTimeout(50);
  const s = await page.evaluate((sel) => ({ ime: window.__ime.join(), focused: document.activeElement?.matches(sel) ?? false, value: document.querySelector(sel).value }), selector);
  await cdp.detach();
  if (s.ime !== "compositionstart,compositionend") wrong.push(`${name}: 変換が 1 回で終わらない: ${s.ime}`);
  if (!s.focused) wrong.push(`${name}: 変換中の描き直しでフォーカスが外れる`);
  if (s.value !== `${before}開発`) wrong.push(`${name}: 確定した後の値が違う（未確定の文字が残る）: ${s.value}`);
  return wrong;
}

/**
 * ドロワーの行は人格に結び付く。表示中のリポジトリの最後の担当が動いて先頭に来ても、同じ電源のボタンが同じ担当を指すか。違う点を返す。
 */
async function keyedChecks(page) {
  const wrong = [];
  // 表示中の人格の行（.cur）と同じリポジトリの行の、電源のボタン
  const buttons = "#dlist ul:has(> .dsw.cur) > .dsw > button[data-act]";
  const before = await page.evaluate((sel) => {
    const all = [...document.querySelectorAll(sel)];
    const last = all.at(-1);
    if (!last || all.length < 2) return null;
    last.dataset.mark = "1";
    return { id: last.dataset.id, at: all.length - 1 };
  }, buttons);
  if (!before) return ["並びを確かめる担当の電源のボタンが 2 つない"];
  await page.evaluate((id) => window.__touch(id), before.id);
  await page.evaluate(() => window.__poll());
  await page.waitForTimeout(50);
  const after = await page.evaluate((sel) => {
    const all = [...document.querySelectorAll(sel)];
    const marked = all.find((b) => b.dataset.mark === "1");
    return { id: marked?.dataset.id ?? null, at: marked ? all.indexOf(marked) : -1 };
  }, buttons);
  if (after.at < 0 || after.at >= before.at) wrong.push(`動いた担当が前に来ない: ${before.at} → ${after.at}`);
  if (after.id !== before.id) wrong.push(`並びが変わると、ボタンが別の担当を指す: ${before.id} → ${after.id}`);
  return wrong;
}

/**
 * 担当を増やすシートで名前を入れ、送るボタンの ▾ のメニューで scene.split のグループを選ぶ。すぐそのグループで増やし（scene.sent の input で split を呼ぶ）、
 * シートを閉じて見出しのバーの「⌄」にフォーカスを戻すか。その前に、増やすのが失敗する間に、送るとメニューが閉じることと、
 * ▾ の道で失敗したら ▾ にフォーカスが戻ることを確かめる。違う点を返す。
 */
async function pickSplitChecks(page, scene) {
  const wrong = [];
  await page.fill("#splitName", "テスト担当");
  const splits = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "split").length);
  // 増やすのが失敗する間に確かめる。▾ のメニューを開いたまま左の「担当を増やす」を押すと、メニューを閉じる
  await page.evaluate(() => { window.__splitFail = true; });
  let k = await splits();
  await page.click("#splitPick");
  await page.click('#splitForm button[type="submit"]');
  await page.waitForFunction((k) => window.__calls.filter((c) => c.tool === "split").length > k, k);
  if (await page.evaluate(() => !document.getElementById("splitPickMenu").hidden)) wrong.push("▾ のメニューを開いたまま左を押すと、メニューが開いたまま残る");
  // ▾ でグループを選んで増やすのが失敗したら、シートと書きかけを残し、▾ にフォーカスを戻す
  k = await splits();
  await page.click("#splitPick");
  await page.click(`#splitPickMenu [data-pick="${scene.split}"]`);
  await page.waitForFunction((k) => window.__calls.filter((c) => c.tool === "split").length > k, k);
  await page.waitForFunction(() => !document.getElementById("splitPick")?.disabled);
  await page.waitForTimeout(50);
  const f = await page.evaluate(() => ({ focused: document.activeElement?.id ?? null, open: !!document.getElementById("splitSheet"), name: document.getElementById("splitName")?.value }));
  if (!f.open || f.name !== "テスト担当") wrong.push(`▾ で増やすのが失敗すると、シートか書きかけが消える: ${JSON.stringify(f)}`);
  if (f.focused !== "splitPick") wrong.push(`▾ で増やすのが失敗しても ▾ にフォーカスが戻らない: ${f.focused}`);
  await page.evaluate(() => { window.__splitFail = false; });
  // レスポンスを待つ間にシートを閉じて開き直し、別の名前を打つ。増やせても、新しい書きかけを消さず、シートを閉じない
  await page.evaluate(() => { window.__splitHold = true; });
  k = await splits();
  await page.click('#splitForm button[type="submit"]');
  await page.waitForFunction((k) => window.__calls.filter((c) => c.tool === "split").length > k, k);
  await page.click("#sheetClose");
  await page.click("#personaPick");
  await page.click("#pact-split");
  await page.waitForSelector("#splitName");
  await page.fill("#splitName", "別の担当");
  await page.evaluate(() => { window.__splitHold = false; window.__splitRelease(); });
  await page.waitForSelector("#toasts .toast");
  await page.waitForFunction(() => !document.getElementById("splitPick")?.disabled);
  const h = await page.evaluate(() => ({ open: !!document.getElementById("splitSheet"), name: document.getElementById("splitName")?.value }));
  if (!h.open || h.name !== "別の担当") wrong.push(`返事を待つ間に開き直したシートを、増やした後に閉じるか、新しい書きかけを消す: ${JSON.stringify(h)}`);
  // レスポンスを待つ間に閉じて開き直しても、書きかけが送った名前のままなら、増やした後に消す（開き直したシートは閉じない）
  await page.evaluate(() => { window.__splitHold = true; });
  k = await splits();
  await page.click('#splitForm button[type="submit"]');
  await page.waitForFunction((k) => window.__calls.filter((c) => c.tool === "split").length > k, k);
  await page.click("#sheetClose");
  await page.click("#personaPick");
  await page.click("#pact-split");
  await page.waitForSelector("#splitName");
  await page.evaluate(() => { window.__splitHold = false; window.__splitRelease(); });
  await page.waitForFunction(() => !document.querySelector('#splitForm button[type="submit"]')?.disabled);
  const g = await page.evaluate(() => ({ open: !!document.getElementById("splitSheet"), name: document.getElementById("splitName")?.value }));
  if (!g.open || g.name !== "") wrong.push(`返事を待つ間に開き直しても、増やした後に送った名前が残るか、シートが閉じる: ${JSON.stringify(g)}`);
  await page.fill("#splitName", "テスト担当");
  // 引き継ぎ元を選んでいれば、▾ の道でも from を送る（scene.sent に from を含める）
  if (scene.sent.from) {
    await page.click("#splitFrom");
    await page.click(`#splitFromMenu [data-from="${scene.sent.from}"]`);
  }
  const n = await page.evaluate(() => window.__calls.length);
  await page.click("#splitPick");
  await page.click(`#splitPickMenu [data-pick="${scene.split}"]`);
  await page.waitForFunction((n) => window.__calls.slice(n).some((c) => c.tool === "split"), n);
  const calls = await page.evaluate((n) => window.__calls.slice(n).filter((c) => c.tool === "split").map((c) => c.input), n);
  if (JSON.stringify(calls) !== JSON.stringify([scene.sent])) wrong.push(`グループを選んで増やすときの呼び方が違う: ${JSON.stringify(calls)}`);
  await page.waitForSelector("#splitSheet", { state: "detached" });
  if ((await page.evaluate(() => document.activeElement?.id ?? null)) !== "personaPick") wrong.push("増やしてシートを閉じても見出しの帯の「⌄」にフォーカスが戻らない");
  return wrong;
}

/**
 * 担当を増やすシートの「引き継ぎ元」の行とメニュー（#678）。シートを開いている前提で、終えたら「なし」に戻す。
 * 行は名前のフィールドのすぐ下に 1 つで、最初は「なし」（下の添え書きは「担当への指示は、起動後にアプリから送ります。」）。「メインから引き継ぐ」「まっさらで始める」のバッジはない。
 * 押すと行の真上に右端を揃えてメニューを開く。項目は「なし（まっさらで始める）」、区切り、「日記を書いてもらう」の下に同じリポジトリの人格（scene.fromItems の [文, 押せるか]）。
 * Esc・外の押下で閉じ、押せない項目を押しても選ばない。scene.fromMenu なら開いた形を撮る（-from-menu）。
 * scene.from の人格を選ぶと、メニューを閉じて行にフォーカスを戻し、行の値（scene.fromName）と添え書きが替わる（-from を撮る）。違う点を返す。
 */
async function fromChecks(page, scene) {
  const wrong = [];
  const look = () => page.evaluate(() => {
    const row = document.getElementById("splitFrom");
    const menu = document.getElementById("splitFromMenu");
    const r = row?.getBoundingClientRect();
    const m = menu && !menu.hidden ? menu.getBoundingClientRect() : null;
    return {
      after: row?.closest(".fromwrap")?.previousElementSibling?.matches("label.field") ?? false,
      value: row?.querySelector(".fv")?.textContent ?? null,
      expanded: row?.getAttribute("aria-expanded") ?? null,
      open: !!m,
      note: document.getElementById("splitNote")?.textContent ?? null,
      items: menu ? [...menu.querySelectorAll("[data-from]")].map((b) => ({ text: [...b.querySelectorAll(".fn, .fs")].map((el) => el.textContent).join(" "), can: !b.disabled, checked: b.getAttribute("aria-checked") })) : [],
      head: menu?.querySelector(".dmenu-h")?.textContent ?? null,
      sep: !!menu?.querySelector(".pmsep"),
      place: m ? { right: Math.round(m.right - r.right), gap: Math.round(r.top - m.bottom), seen: m.top >= 0 } : null,
      focused: document.activeElement?.id ?? null,
      cards: !!document.querySelector("#splitForm .choice, #splitForkYes, #splitForkNo"),
    };
  });
  const BASE = "担当への指示は、起動後にアプリから送ります。";
  let s = await look();
  if (s.cards) wrong.push("「メインから引き継ぐ」「まっさらで始める」の札が残っている");
  if (!s.after) wrong.push("「引き継ぎ元」の行が名前の欄のすぐ下にない");
  if (s.value !== "なし") wrong.push(`引き継ぎ元が最初から「なし」でない: ${s.value}`);
  if (s.note !== BASE) wrong.push(`「なし」の添え書きが違う: ${s.note}`);
  await page.click("#splitFrom");
  s = await look();
  if (!s.open || s.expanded !== "true") wrong.push("「引き継ぎ元」の行を押してもメニューが開かない");
  else {
    if (s.head !== "日記を書いてもらう" || !s.sep) wrong.push(`メニューの区切りか「日記を書いてもらう」がない: ${s.head}`);
    if (s.items[0]?.text !== "なし まっさらで始める" || s.items[0]?.checked !== "true") wrong.push(`メニューの先頭が、印の付いた「なし（まっさらで始める）」でない: ${JSON.stringify(s.items[0])}`);
    const got = s.items.slice(1).map((i) => [i.text, i.can]);
    if (scene.fromItems && JSON.stringify(got) !== JSON.stringify(scene.fromItems)) wrong.push(`メニューの人格が違う: ${JSON.stringify(got)}`);
    if (!s.place || Math.abs(s.place.right) > 1 || s.place.gap < 0 || s.place.gap > 8 || !s.place.seen) wrong.push(`メニューが行の真上に右端を揃えて画面の中に開いていない: ${JSON.stringify(s.place)}`);
    if (s.focused !== "splitFrom") wrong.push(`開くとフォーカスが動く: ${s.focused}`);
  }
  if (scene.fromMenu) await shoot(page, scene, "from-menu");
  // 押せない項目（エラー・セッションのない人格）を押しても選ばない
  const off = await page.$("#splitFromMenu [data-from]:disabled");
  if (off) {
    await off.click({ force: true });
    if ((await look()).value !== "なし") wrong.push("押せない人格を選べた");
  }
  // Esc はメニューだけを閉じ、シートは開いたまま。外を押しても閉じる
  if (!(await look()).open) await page.click("#splitFrom");
  await page.keyboard.press("Escape");
  s = await look();
  if (s.open) wrong.push("Esc でメニューが閉じない");
  if (!(await page.$("#splitSheet"))) wrong.push("メニューを閉じる Esc でシートまで閉じた");
  await page.click("#splitFrom");
  await page.click("#splitNote");
  if ((await look()).open) wrong.push("外を押してもメニューが閉じない");
  if (scene.from) {
    await page.click("#splitFrom");
    await page.click(`#splitFromMenu [data-from="${scene.from}"]`);
    await page.waitForTimeout(50);
    s = await look();
    if (s.open) wrong.push("引き継ぎ元を選んでもメニューが閉じない");
    if (s.value !== scene.fromName) wrong.push(`選んだ引き継ぎ元が行に出ない: ${s.value}`);
    if (s.note !== `${scene.fromName} に日記を頼み、その日記を読んで始めます。${BASE}`) wrong.push(`引き継ぎ元を選んだ添え書きが違う: ${s.note}`);
    if (s.focused !== "splitFrom") wrong.push(`選んだ後、フォーカスが「引き継ぎ元」の行に戻らない: ${s.focused}`);
    await page.evaluate(() => document.activeElement?.blur());
    await shoot(page, scene, "from");
    await page.click("#splitFrom");
    if ((await look()).items.find((i) => i.checked === "true")?.text.startsWith(scene.fromName) !== true) wrong.push("選んだ引き継ぎ元にメニューの印が付かない");
    await page.keyboard.press("Escape");
    // 引き継ぎ元から増やすのを den に断られたら、シートを開き直し、書きかけ（名前と引き継ぎ元）と理由を出す（#686-a）
    await page.fill("#splitName", "断られる担当");
    await page.evaluate(() => { window.__splitFail = true; });
    const k = await page.evaluate(() => window.__calls.length);
    await page.click('#splitForm button[type="submit"]');
    await page.waitForFunction((k) => window.__calls.slice(k).some((c) => c.tool === "split"), k);
    await page.waitForSelector('#splitSheet #splitForm .err[role="alert"]', { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => { window.__splitFail = false; });
    const back = await page.evaluate((k) => ({
      open: !!document.getElementById("splitSheet"),
      err: document.querySelector("#splitForm .err")?.textContent ?? null,
      name: document.getElementById("splitName")?.value ?? null,
      from: document.querySelector("#splitFrom .fv")?.textContent ?? null,
      sent: window.__calls.slice(k).find((c) => c.tool === "split")?.input.from ?? null,
    }), k);
    if (back.sent !== scene.from) wrong.push(`引き継ぎ元を選んで送っても from を付けない: ${back.sent}`);
    if (!back.open || back.err !== "担当を増やせませんでした" || back.name !== "断られる担当" || back.from !== scene.fromName) wrong.push(`断られても、シートを開き直して書きかけと理由を出さない: ${JSON.stringify(back)}`);
    await page.fill("#splitName", "");
    // 選んでいた引き継ぎ元がエラーになったら「なし」と出し、下書きも「なし」に戻す。直っても黙って戻さない（#686-d）
    await page.evaluate((id) => window.__setState(id, "error"), scene.from);
    await page.waitForFunction(() => document.querySelector("#splitFrom .fv")?.textContent === "なし", null, { timeout: 5000 }).catch(() => wrong.push("選んでいた引き継ぎ元がエラーになっても「なし」と出さない"));
    await page.evaluate((id) => window.__setState(id, "offline"), scene.from);
    await page.waitForTimeout(150);
    if ((await look()).value !== "なし") wrong.push("エラーから戻った引き継ぎ元に、黙って戻る");
  }
  // 背の低い画面（横向きのスマホなど）。シートの中をスクロールした所でメニューを開いても、シートのスクロールは動かず、メニューは画面の中に収まる（#686-c）
  const size = page.viewportSize();
  try {
    await page.setViewportSize({ width: size.width, height: 360 });
    await page.waitForTimeout(100);
    const top0 = await page.evaluate(() => {
      const sheet = document.getElementById("splitSheet");
      sheet.scrollTop = sheet.scrollHeight;
      return sheet.scrollTop;
    });
    await page.evaluate(() => document.getElementById("splitFrom").click());
    await page.waitForTimeout(100);
    const c = await page.evaluate(() => {
      const sheet = document.getElementById("splitSheet");
      const m = document.getElementById("splitFromMenu").getBoundingClientRect();
      const b = sheet.querySelector('#splitForm button[type="submit"]').getBoundingClientRect();
      return { top: sheet.scrollTop, menu: m.top >= 0 && m.bottom <= innerHeight + 0.5, submit: b.bottom <= innerHeight + 0.5 && b.top >= 0 };
    });
    if (top0 <= 0) wrong.push("背の低い画面で、シートの中がスクロールしない（確かめられない）");
    if (c.top !== top0) wrong.push(`背の低い画面でメニューを開くと、シートのスクロールが動く: ${top0} → ${c.top}`);
    if (!c.menu) wrong.push("背の低い画面で、メニューが画面からはみ出す");
    if (!c.submit) wrong.push("背の低い画面でメニューを開くと、送るボタンが画面の外へ出る");
    await page.keyboard.press("Escape");
  } finally {
    await page.setViewportSize(size);
    await page.waitForTimeout(100);
  }
  if (scene.from) {
    await page.click("#splitFrom");
    await page.click('#splitFromMenu [data-from=""]');
    if ((await look()).value !== "なし") wrong.push("「なし」を選び直せない");
  }
  await page.evaluate(() => document.activeElement?.blur());
  return wrong;
}

/**
 * ドロワーの、日記を待っている増やしの行（daemon.splits。#678）。ドロワーを開いている前提。
 * scene.wait の行が、引き継ぎ元の行のすぐ後ろに、回るマークと名前、その下の「<引き継ぎ元> の日記を待っています」の 2 行で出て、押せない（data-go がない）。
 * den が担当を起こして一覧に出たら（__splitDone）、待つ行はふつうの行に替わる。違う点を返す。
 */
async function waitChecks(page, scene) {
  const wrong = [];
  const w = scene.wait;
  const s = await page.evaluate((id) => {
    const li = document.getElementById(`wait-${id}`);
    if (!li) return null;
    const row = li.querySelector(".row");
    const r = row.getBoundingClientRect();
    return {
      prev: li.previousElementSibling?.querySelector("[data-go]")?.dataset.go ?? null,
      name: row.querySelector(".id")?.textContent ?? null,
      sub: row.querySelector(".sub")?.textContent ?? null,
      spin: !!row.querySelector(".zspin"),
      go: !!li.querySelector("[data-go], a, button"),
      lines: row.querySelector(".sub").getBoundingClientRect().top > row.querySelector(".id").getBoundingClientRect().bottom - 1,
      tall: r.height >= 52,
    };
  }, w.id);
  if (!s) return ["日記を待つ行がない"];
  if (s.prev !== w.from) wrong.push(`日記を待つ行が引き継ぎ元の行の後ろにない: ${s.prev}`);
  if (s.name !== w.name || s.sub !== scene.waitSub) wrong.push(`日記を待つ行の文が違う: ${s.name} / ${s.sub}`);
  if (!s.spin) wrong.push("日記を待つ行に回る印がない");
  if (s.go) wrong.push("日記を待つ行を押せる");
  if (!s.lines || !s.tall) wrong.push("日記を待つ行が 2 行になっていない");
  // 検索で日記を待つ行だけに当たるときも、そのリポジトリのまとまりを残して待つ行を出す（#686-b）
  await page.click("[data-toggle-search]");
  await page.fill("#q", w.name);
  await page.waitForTimeout(100);
  const hit = await page.evaluate((id) => ({ wait: !!document.getElementById(`wait-${id}`), rows: document.querySelectorAll("#dlist .dsw").length }), w.id);
  if (!hit.wait || hit.rows !== 0) wrong.push(`検索で日記を待つ行だけに当たるとき、待つ行を出さない: ${JSON.stringify(hit)}`);
  await page.click("[data-toggle-search]");
  await page.evaluate((id) => window.__splitDone(id), w.id);
  await page.waitForFunction((id) => !document.getElementById(`wait-${id}`) && !!document.querySelector(`#dlist [data-go="${id}"]`), w.id, { timeout: 5000 }).catch(() => wrong.push("担当が一覧に出ても、日記を待つ行がふつうの行に替わらない"));
  return wrong;
}

/** 担当を増やすフォームで、名前を入れずに 2 回送っても、送れない理由（role="alert"）を毎回出し直すか。違う点を返す。 */
async function splitErrorChecks(page) {
  const wrong = [];
  // 撮り終えた後に、ドロワーの下でも押せるよう DOM から送る
  const submit = () => page.evaluate(() => document.querySelector('#splitForm button[type="submit"]').click());
  await page.waitForSelector("#splitName");
  await page.evaluate(() => {
    const input = document.getElementById("splitName");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await submit();
  await page.waitForSelector('#splitForm .err[role="alert"]', { state: "attached" });
  await page.evaluate(() => { document.querySelector("#splitForm .err").dataset.mark = "1"; });
  await submit();
  await page.waitForTimeout(50);
  const s = await page.evaluate(() => {
    const err = document.querySelector('#splitForm .err[role="alert"]');
    return { text: err?.textContent ?? null, fresh: !!err && err.dataset.mark !== "1", focused: document.activeElement?.id ?? null };
  });
  if (s.text !== "担当の名前を入れてください") wrong.push(`送れない理由が違う: ${s.text}`);
  if (!s.fresh) wrong.push("同じ理由が続くと、出し直さない（読み上げない）");
  if (s.focused !== "splitName") wrong.push(`送れないときに名前の欄へフォーカスしない: ${s.focused}`);
  return wrong;
}

/**
 * トーストを出し入れしても、role="alert" の要素（マージ権の失敗の理由など）が作り直されないか。違う点を返す。
 * トーストは人格のメニューの自分の操作で出す。出ている間に一覧が届いても、トーストの要素も作り直されない。
 */
async function toastChecks(page) {
  const wrong = [];
  const alerts = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[role="alert"]')];
    els.forEach((el) => { el.dataset.mark = "1"; });
    return els.length;
  });
  if (!alerts) wrong.push("確かめる role=\"alert\" の要素がない");
  const own = await ownButton(page);
  await page.click(own.sel);
  await page.waitForSelector("#toasts .toast");
  await own.close();
  await page.evaluate(() => { document.querySelector("#toasts .toast").dataset.mark = "1"; });
  await page.evaluate(() => window.__poll());
  await page.waitForTimeout(50);
  if ((await page.evaluate(() => document.querySelector("#toasts .toast")?.dataset.mark ?? null)) !== "1") wrong.push("描き直しでトーストが作り直される");
  await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
  const kept = await page.evaluate(() => [...document.querySelectorAll('[role="alert"]')].filter((el) => el.dataset.mark === "1").length);
  if (kept !== alerts) wrong.push(`トーストの出し入れで role="alert" の要素が作り直される: ${kept}/${alerts}`);
  return wrong;
}

/** バージョンの日時の表記（M/D HH:mm）。ブラウザと同じ時間帯で出す。 */
const builtAt = (t) => {
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * ドロワーの一覧の最後のバージョンの表が、場面の期待（scene.builds）と合っているか。違う点を返す。
 * scene.builds がない場面には表がないこと。
 */
async function buildChecks(page, scene) {
  const wrong = [];
  const b = await page.evaluate(() => {
    const box = document.querySelector("#dlist > .dbuild");
    if (!box) return null;
    const probe = document.createElement("span");
    probe.style.color = "color-mix(in srgb, var(--muted) 72%, var(--bg))";
    box.appendChild(probe);
    const ver = getComputedStyle(probe).color;
    probe.remove();
    const list = document.getElementById("dlist");
    const before = box.previousElementSibling;
    const s = getComputedStyle(box);
    const table = box.querySelector("table");
    const rect = (el) => el.getBoundingClientRect();
    const mid = (el) => rect(el).top + rect(el).height / 2;
    const lr = rect(list), ls = getComputedStyle(list);
    const inner = { left: lr.left + parseFloat(ls.paddingLeft), right: lr.right - parseFloat(ls.paddingRight) };
    return {
      last: box === list.lastElementChild,
      gap: before ? Math.round(rect(box).top - rect(before).bottom) : null,
      line: s.borderTopWidth === "1px" && s.borderTopStyle === "solid" && s.borderTopColor === window.__color("--line"),
      pad: s.paddingTop,
      centered: Math.abs(rect(table).left - inner.left - (inner.right - rect(table).right)) < 1,
      font: getComputedStyle(table).fontSize,
      lineHeight: getComputedStyle(table).lineHeight,
      nums: getComputedStyle(table).fontVariantNumeric.includes("tabular-nums"),
      rows: [...table.querySelectorAll("tr")].map((tr) => {
        const cells = [...tr.children];
        const icon = tr.querySelector("th .bic");
        const iconSvg = icon?.querySelector("svg");
        const code = cells[1]?.querySelector("code");
        const btn = tr.querySelector("td.rl button");
        const btnSvg = btn?.querySelector("svg");
        const colors = [iconSvg, code, cells[2], btn].filter(Boolean).map((el) => getComputedStyle(el).color);
        return {
          cells: cells.length,
          title: icon?.getAttribute("title") ?? null,
          label: icon?.getAttribute("aria-label") ?? null,
          icon: iconSvg ? `${rect(iconSvg).width}x${rect(iconSvg).height}` : null,
          iconMid: iconSvg ? Math.abs(mid(iconSvg) - mid(tr)) < 1 : false,
          commit: code?.textContent ?? null,
          mono: code ? getComputedStyle(code).fontFamily === window.__mono() : false,
          at: cells[2]?.textContent ?? null,
          reload: btn ? { label: btn.getAttribute("aria-label"), title: btn.getAttribute("title"), size: `${rect(btn).width}x${rect(btn).height}`, svg: `${rect(btnSvg).width}x${rect(btnSvg).height}`, bg: getComputedStyle(btn).backgroundColor, border: getComputedStyle(btn).borderTopWidth } : null,
          sameColor: colors.length > 0 && colors.every((c) => c === ver),
          height: rect(tr).height,
        };
      }),
    };
  });
  if (!scene.builds) {
    if (b) wrong.push("版のない場面に版の表がある");
    return wrong;
  }
  if (!b) return ["版の表がない"];
  if (!b.last) wrong.push("版の表が一覧の一番最後にない");
  if (b.gap !== 16) wrong.push(`最後の人格と区切り線の間が 16px でない: ${b.gap}`);
  if (!b.line) wrong.push("上の区切り線が 1px の --line でない");
  if (b.pad !== "14px") wrong.push(`区切り線と表の間が 14px でない: ${b.pad}`);
  if (!b.centered) wrong.push("表が中央揃えでない");
  if (b.font !== "12.5px" || b.lineHeight !== "22px") wrong.push(`文字が 12.5px・行の高さ 22px でない: ${b.font} ${b.lineHeight}`);
  if (!b.nums) wrong.push("数字が tabular-nums でない");
  const NAMES = { server: "サーバー（den）", client: "クライアント（このコンソール）" };
  const want = scene.builds.map((x) => ({ ...x, name: NAMES[x.side], at: x.built_at === undefined ? "" : builtAt(x.built_at) }));
  if (b.rows.length !== want.length) wrong.push(`行の数が違う: ${b.rows.length}`);
  b.rows.forEach((r, i) => {
    const w = want[i];
    if (!w) return;
    const at = `${w.side}: `;
    if (r.cells !== 4) wrong.push(`${at}列が 4 つでない: ${r.cells}`);
    if (r.title !== w.name || r.label !== w.name) wrong.push(`${at}アイコンのツールチップが違う: ${r.title}`);
    if (r.icon !== "16x16") wrong.push(`${at}アイコンが 16px でない: ${r.icon}`);
    if (!r.iconMid) wrong.push(`${at}アイコンが行の上下中央にない`);
    if (r.commit !== w.commit) wrong.push(`${at}番号が違う: ${r.commit}`);
    if (!r.mono) wrong.push(`${at}番号が等幅でない`);
    if (r.at !== w.at) wrong.push(`${at}日時が違う: ${r.at}`);
    if (!r.sameColor) wrong.push(`${at}アイコン・番号・日時・リロードが同じ 1 色でない`);
    if (w.side === "client") {
      if (!r.reload) wrong.push(`${at}リロードのアイコンがない`);
      else {
        if (r.reload.label !== "読み直す" || r.reload.title !== "読み直す") wrong.push(`${at}リロードのツールチップが違う: ${r.reload.title}`);
        if (r.reload.size !== "28x28") wrong.push(`${at}リロードの押せる範囲が 28px でない: ${r.reload.size}`);
        if (r.reload.svg !== "15x15") wrong.push(`${at}リロードのアイコンが 15px でない: ${r.reload.svg}`);
        if (r.reload.bg !== "rgba(0, 0, 0, 0)" || r.reload.border !== "0px") wrong.push(`${at}リロードに枠か地がある`);
      }
    } else if (r.reload) wrong.push(`${at}サーバーの行にリロードのアイコンがある`);
  });
  // リロードのアイコンがあっても行の高さを崩さない
  if (new Set(b.rows.map((r) => r.height)).size > 1) wrong.push(`行の高さが揃っていない: ${b.rows.map((r) => r.height).join(", ")}`);
  return wrong;
}

/**
 * ドロワーの連絡係の行が、場面の期待（scene.liaison: 点の状態）と合っているか。違う点を返す。scene.liaison がない場面には行がないこと。
 * 人格の一覧の一番最後（バージョンの表の上）に `● 🦜 連絡係　常時起動` の 1 行。サポートの行があればその下に並べ、ひとつの区切り（.dtail）に入れる。
 * 区切りは上の人格の行から 14px あけ、上に 1px の --line の線。行は人格の行と同じ全幅の高さ 52px で、下に 1px の --line の線。
 * 点は人格の行と同じ形（自動復帰の輪付き）。右端の「常時起動」は人格の行の時刻と同じ位置・字。行は押しても何も起きない。枠の数に数えず、人格の画面へも移らない。
 */
async function liaisonChecks(page, scene) {
  const l = await page.evaluate(() => {
    const box = document.querySelector("#dlist > .dtail > .dliaison");
    if (!box) return null;
    const tail = box.parentElement;
    const list = document.getElementById("dlist");
    const item = box.querySelector("li");
    const row = box.querySelector("li > .row");
    const rect = (el) => el.getBoundingClientRect();
    const dot = row.querySelector(".dot");
    const sub = row.querySelector(".sub");
    // 人格の行の時刻（右端の字）。全員がオフラインのリポジトリの 1 行には時刻がないので、ある行から取る。開いている・ずらしている行はずれるので除く
    const time = [...list.querySelectorAll(".dsw:not(.open):not(.sliding) .row .sub")].find((el) => el.textContent.trim());
    const font = (el) => { const s = getComputedStyle(el); return { size: s.fontSize, color: s.color, right: Math.round(rect(el).right) }; };
    const prev = tail.previousElementSibling;
    const next = tail.nextElementSibling;
    const lr = rect(list), bs = getComputedStyle(tail), rs = getComputedStyle(item);
    const lineTop = rect(tail).top;
    const first = tail.querySelector("li > .row, li > .wslide > .row");
    return {
      afterList: !!prev && !prev.classList.contains("dbuild") && !box.nextElementSibling,
      beforeBuild: !next || next.classList.contains("dbuild"),
      rows: box.querySelectorAll("li").length,
      nested: !!row && box.querySelectorAll(".row").length === 1,
      line: bs.borderTopWidth === "1px" && bs.borderTopColor === window.__color("--line") && rs.borderBottomWidth === "1px" && rs.borderBottomColor === window.__color("--line"),
      full: Math.abs(rect(box).left - lr.left) < 1 && Math.abs(rect(box).right - lr.left - list.clientWidth) < 1 && Math.abs(rect(row).width - rect(box).width) < 1,
      title: dot?.getAttribute("title") ?? null,
      rowGap: Math.round(rect(first).top - (lineTop + 1)),
      topGap: prev ? Math.round(lineTop - rect(prev).bottom) : null,
      height: rect(row).height,
      dot: dot ? [...dot.classList].filter((c) => c !== "dot").sort().join(" ") : null,
      emoji: row.querySelector(".emoji")?.textContent ?? null,
      name: row.querySelector(".id")?.textContent ?? null,
      label: item.getAttribute("aria-label"),
      go: row.classList.contains("go") || row.hasAttribute("data-go") || !!item.querySelector("a"),
      buttons: item.querySelectorAll("button").length,
      sub: sub ? { text: sub.textContent.trim(), ...font(sub) } : null,
      time: time ? font(time) : null,
      online: document.getElementById("donline")?.textContent ?? null,
    };
  });
  if (!scene.liaison) return l ? ["連絡係のない場面に連絡係の行がある"] : [];
  if (!l) return ["連絡係の行がない"];
  const wrong = [];
  if (!l.afterList || !l.beforeBuild) wrong.push("連絡係の行が人格の一覧の一番最後（版の表の上）にない");
  if (l.rows !== 1) wrong.push(`連絡係の行が 1 行でない: ${l.rows}`);
  if (!l.nested) wrong.push("連絡係の行が人格の行と同じ入れ子（li > .row）でない");
  if (!l.line) wrong.push("行の上下の線が 1px の --line でない");
  if (!l.full) wrong.push("行が一覧の左右の端まで届く全幅でない");
  if (l.rowGap !== 0) wrong.push(`上の線と行の間があいている: ${l.rowGap}`);
  if (l.topGap !== 14) wrong.push(`上の人格の行と連絡係の行の間が 14px でない: ${l.topGap}`);
  if (l.height !== 52) wrong.push(`行の高さが 52px でない: ${l.height}`);
  if (l.dot !== [scene.liaison, "keep"].sort().join(" ")) wrong.push(`点が違う: ${l.dot}`);
  if (l.emoji !== "🦜" || l.name !== "連絡係") wrong.push(`名前が違う: ${l.emoji} ${l.name}`);
  // 読み上げ名と点のツールチップは、連絡係の状態の言葉
  const SAID = { running: "オンライン", starting: "起動中", stopped: "オフライン（再起動を待っている）" };
  const said = SAID[scene.payloads.daemon.liaison];
  if (l.label !== `連絡係（${said}、常時起動）`) wrong.push(`読み上げ名が違う: ${l.label}`);
  if (l.title !== said) wrong.push(`点のツールチップが違う: ${l.title}`);
  if (l.go) wrong.push("連絡係の行が人格の画面へのリンクになっている");
  if (l.buttons) wrong.push(`連絡係の行にボタンがある: ${l.buttons}`);
  // 右端の「常時起動」は、人格の行の時刻と同じ位置・大きさ・色の字
  if (!l.sub) wrong.push("「常時起動」の字がない");
  else {
    if (l.sub.text !== "常時起動") wrong.push(`右端の字が違う: ${l.sub.text}`);
    if (!l.time) wrong.push("見比べる人格の行の時刻がない");
    else if ((l.sub.right !== l.time.right || l.sub.size !== l.time.size || l.sub.color !== l.time.color)) wrong.push(`「常時起動」が人格の行の時刻とそろっていない: ${JSON.stringify(l.sub)} ${JSON.stringify(l.time)}`);
  }
  // ドロワーの見出しに「オンライン n/m」は出さない
  if (l.online !== null) wrong.push(`ドロワーの見出しにオンラインの数を出している: ${l.online}`);
  // 押しても何も起きない（人格の画面へ移らず、通知も出ない）
  const before = await page.evaluate(() => location.href);
  await page.click("#dliaison .sub");
  await page.click("#dliaison .id");
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => ({ href: location.href, toast: !!document.querySelector("#toasts .toast") }));
  if (after.href !== before) wrong.push(`連絡係の行を押すと移る: ${after.href}`);
  if (after.toast) wrong.push("連絡係の行を押すと知らせが出る");
  return wrong;
}

/**
 * ドロワーのサポートの行（#483）。scene.support（{ dot: 点の状態 }）がない場面には行がないこと。違う点を返す。
 * サポートはリポジトリのまとまり（「🛟 サポート」の見出しと「メイン」の行）にせず、連絡係のすぐ上（区切り .dtail の先頭）に `● 🛟 サポート　7分前` の 1 行で出す。
 * 行はほかの人格の行と同じ（点・時刻・押してサポートの画面に移るリンク・ずらすと出る電源のボタン）。自動復帰の対象でなければ点に輪を付けない。
 * 検索と絞り込みはほかの人格と同じく効く。検索は表示名（サポート）だけで当てる。サポートだけが当たれば、人格の一覧の代わりにサポートの行を、間と上の線のない区切りで出す。
 */
async function supportChecks(page, scene) {
  const read = () => page.evaluate(() => {
    const list = document.getElementById("dlist");
    const item = list.querySelector('.dsw[data-swipe="_support"]');
    const rect = (el) => el.getBoundingClientRect();
    if (!item) return { item: null, empty: !!list.querySelector(".dempty"), rows: list.querySelectorAll(".dsw").length };
    const tail = item.closest(".dtail");
    const row = item.querySelector(".row");
    const sub = row.querySelector(".sub");
    const time = [...list.querySelectorAll(".dsw:not(.open):not(.sliding) .row .sub")].find((el) => el !== sub && el.textContent.trim());
    const font = (el) => { const s = getComputedStyle(el); return { size: s.fontSize, color: s.color, right: Math.round(rect(el).right) }; };
    const prev = tail?.previousElementSibling;
    const ts = tail && getComputedStyle(tail);
    return {
      item: true,
      // 上に何もないときの区切りの間と上の線
      bare: !prev && ts.marginTop === "0px" && ts.borderTopWidth === "0px",
      inTail: !!tail && tail.firstElementChild === item.parentElement,
      liaisonNext: !!tail && item.parentElement.nextElementSibling?.classList.contains("dliaison"),
      topGap: prev ? Math.round(rect(tail).top - rect(prev).bottom) : null,
      grouped: [...list.querySelectorAll(".ghead")].some((h) => h.textContent.includes("サポート")) || list.querySelectorAll('[data-go="_support"]').length !== 1,
      dot: [...row.querySelector(".dot").classList].filter((c) => c !== "dot").sort().join(" "),
      emoji: row.querySelector(".emoji")?.textContent ?? null,
      name: row.querySelector(".id")?.textContent ?? null,
      href: row.querySelector("a.plink")?.getAttribute("href") ?? null,
      power: !!item.querySelector(":scope > button.dpw"),
      sub: sub ? { text: sub.textContent.trim(), ...font(sub) } : null,
      time: time ? font(time) : null,
      empty: !!list.querySelector(".dempty"),
      rows: list.querySelectorAll(".dsw").length,
    };
  });
  const s = await read();
  if (!scene.support) return s.item ? ["サポートのない場面にサポートの行がある"] : [];
  if (!s.item) return ["サポートの行がない"];
  const wrong = [];
  if (!s.inTail) wrong.push("サポートの行が区切り（.dtail）の先頭にない");
  if (scene.liaison && !s.liaisonNext) wrong.push("サポートの行のすぐ下に連絡係の行がない");
  if (s.topGap !== 14) wrong.push(`人格の一覧とサポートの行の間が 14px でない: ${s.topGap}`);
  if (s.grouped) wrong.push("サポートがリポジトリのまとまりとして出ている");
  if (s.dot !== scene.support.dot) wrong.push(`点が違う（自動復帰の対象でなければ輪なし）: ${s.dot}`);
  if (s.emoji !== "🛟" || s.name !== "サポート") wrong.push(`名前が違う: ${s.emoji} ${s.name}`);
  if (s.href !== "/p/_support") wrong.push(`サポートの画面へのリンクでない: ${s.href}`);
  if (!s.power) wrong.push("ずらすと出る電源のボタンがない");
  if (!s.sub || !/分前$/.test(s.sub.text)) wrong.push(`右端に時刻がない: ${s.sub?.text}`);
  else if (s.time && (s.sub.right !== s.time.right || s.sub.size !== s.time.size || s.sub.color !== s.time.color)) wrong.push(`時刻がほかの人格の行とそろっていない: ${JSON.stringify(s.sub)} ${JSON.stringify(s.time)}`);
  // 確かめた後に戻す、場面の元の絞り込みと検索
  const was = await page.evaluate(() => ({ filter: document.querySelector('[data-filter][aria-checked="true"]')?.dataset.filter ?? "all", search: document.getElementById("dsearchbtn").getAttribute("aria-pressed") === "true", query: document.getElementById("q").value }));
  // 検索はほかの人格と同じく効く。「サポ」ではサポートの行だけを出し（空の通知の代わりに）、区切りは上に何もないので間と上の線をなくす。「lunch」では当たらない
  if (!was.search) await page.click("[data-toggle-search]");
  await page.fill("#q", "サポ");
  const only = await read();
  if (!only.item || only.rows !== 1 || only.empty) wrong.push(`「サポ」で探して、サポートの行だけにならない: ${JSON.stringify({ item: only.item, rows: only.rows, empty: only.empty })}`);
  else if (!only.bare) wrong.push("「サポ」で探して上に何もないのに、区切りに間か上の線がある");
  await page.fill("#q", "lunch");
  if ((await read()).item) wrong.push("「lunch」で探しても、サポートの行が残る");
  // サポートは表示名だけで当てる。repo（_support）の一部では当たらない
  for (const q of ["_", "port"]) {
    await page.fill("#q", q);
    if ((await read()).item) wrong.push(`「${q}」で探すと、repo（_support）でサポートの行が当たる`);
  }
  await page.fill("#q", was.query);
  if (!was.search) await page.click("[data-toggle-search]");
  // 絞り込みも効く。「オフライン」ではオンラインのサポートを外す
  await page.click("[data-filter-toggle]");
  await page.click('[data-filter="offline"]');
  if ((await read()).item) wrong.push("「オフライン」で絞っても、オンラインのサポートの行が残る");
  await page.click("[data-filter-toggle]");
  await page.click(`[data-filter="${was.filter}"]`);
  return wrong;
}

/**
 * ユーザのアイコンと、アカウントのメニュー。メニューを開いて <場面>-<幅>-account.png に撮り、Esc で閉じる。違う点を返す。
 * 幅 700px 未満: ドロワーの一番下の段の左隅に 40px の丸（--surface-2 の地、18px の人の線画は --muted）、右に「閉じる」を残りの幅いっぱいで並べる。
 *   メニューはアイコンの真上に開き、左端をアイコンの左端に揃える。
 * 幅 700px 以上: ドロワーの一番下の段を出さない。フッターのタブのバーの右に、「一覧」ボタンと同じ 54px の丸（--surface の地、--line の枠、--shadow、20px の人の線画は --muted）。
 *   メニューはアイコンの真上に開き、右端をアイコンの右端に揃える。
 * 項目は上から「ログアウト」、区切りの線（1px の --line）、「保存とバックアップ」（保存とバックアップの画面を開く）、「コマンドフィルター」（コマンドフィルターの画面を開く）、
 * 「リポジトリ」（リポジトリの画面を開く）。16px のアイコンと 15px の字。4 項目とも字は --fg。「ログアウト」は押せる形（aria-disabled を付けず、薄くしない）で出す。
 */
async function accountChecks(page, scene) {
  const wrong = [];
  // 前の操作の通知がメニューに重ならないよう、消えるのを待つ
  await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
  wrong.push(...(await drawerAccountChecks(page)));
  await page.click("#acctbtn");
  await page.waitForSelector("#acctmenu:not([hidden])");
  const m = await page.evaluate(() => {
    const r = (el) => el.getBoundingClientRect();
    const btn = document.getElementById("acctbtn");
    const menu = document.getElementById("acctmenu");
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    const item = document.getElementById("logout");
    const svg = item?.querySelector("svg");
    const text = item?.querySelector("span");
    const b = r(btn), mr = r(menu), d = r(document.getElementById("drawer"));
    const hit = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
    return {
      expanded: btn.getAttribute("aria-expanded"),
      role: menu.getAttribute("role"),
      left: mr.left - b.left,
      right: mr.right - b.right,
      gap: b.top - mr.bottom,
      inDrawer: mr.left >= d.left && mr.right <= d.right && mr.top >= d.top,
      inView: mr.left >= 0 && mr.top >= 0 && mr.right <= innerWidth && mr.bottom <= innerHeight,
      onTop: !!hit && menu.contains(hit),
      look: getComputedStyle(menu).backgroundColor === window.__color("--surface") && getComputedStyle(menu).borderTopColor === window.__color("--line"),
      items: items.map((x) => x.textContent.trim()),
      // 並び（項目と区切りの線）と、区切りの線の形
      order: [...menu.children].map((x) => (x.getAttribute("role") === "separator" ? "--" : x.textContent.trim())),
      sep: (() => {
        const el = menu.querySelector('[role="separator"]');
        return el ? { h: r(el).height, bg: getComputedStyle(el).backgroundColor === window.__color("--line") } : null;
      })(),
      repos: (() => {
        const el = document.getElementById("openRepos");
        const s = el?.querySelector("svg"), t = el?.querySelector("span");
        return el ? { svg: `${r(s).width}x${r(s).height}`, font: getComputedStyle(t).fontSize, color: getComputedStyle(el).color } : null;
      })(),
      store: (() => {
        const el = document.getElementById("openStore");
        const s = el?.querySelector("svg"), t = el?.querySelector("span");
        return el ? { svg: `${r(s).width}x${r(s).height}`, font: getComputedStyle(t).fontSize, color: getComputedStyle(el).color } : null;
      })(),
      svg: svg ? `${r(svg).width}x${r(svg).height}` : null,
      font: text ? getComputedStyle(text).fontSize : null,
      color: item ? getComputedStyle(item).color : null,
      opacity: text && svg ? [getComputedStyle(text).opacity, getComputedStyle(svg).opacity] : null,
      disabled: item?.getAttribute("aria-disabled") ?? null,
      fg: window.__color("--fg"),
      mutedColor: window.__color("--muted"),
      focused: document.activeElement?.id ?? null,
    };
  });
  if (m.expanded !== "true" || m.role !== "menu") wrong.push(`開いたメニューの印が違う: ${m.expanded} ${m.role}`);
  if (Math.abs(m.left) >= 1) wrong.push(`メニューの左端が「設定」の左端とずれている: ${m.left}px`);
  if (!m.inDrawer || !m.onTop) wrong.push("メニューがドロワーの中で一覧の上に重なっていない");
  if (m.gap < 0 || m.gap > 8) wrong.push(`メニューが「設定」の真上にない: ${m.gap}px`);
  if (!m.look) wrong.push("メニューが絞り込みのメニューと同じ見た目でない");
  if (m.items.join() !== "ログアウト,保存とバックアップ,ログフィルター,コマンドフィルター,会議と共有のメモリ,リポジトリと担当") wrong.push(`メニューの項目が違う: ${m.items.join()}`);
  if (m.order.join() !== "ログアウト,--,保存とバックアップ,ログフィルター,コマンドフィルター,会議と共有のメモリ,リポジトリと担当") wrong.push(`「ログアウト」の下に区切りの線がない: ${m.order.join()}`);
  if (!m.sep || m.sep.h !== 1 || !m.sep.bg) wrong.push(`区切りの線が 1px の --line でない: ${JSON.stringify(m.sep)}`);
  if (!m.repos || m.repos.svg !== "16x16" || m.repos.font !== "15px" || m.repos.color !== m.fg) wrong.push(`「リポジトリと担当」が 16px のアイコン・15px の --fg の字でない: ${JSON.stringify(m.repos)}`);
  if (!m.store || m.store.svg !== "16x16" || m.store.font !== "15px" || m.store.color !== m.fg) wrong.push(`「保存とバックアップ」が 16px のアイコン・15px の --fg の字でない: ${JSON.stringify(m.store)}`);
  if (m.svg !== "16x16" || m.font !== "15px") wrong.push(`項目のアイコンが 16px・字が 15px でない: ${m.svg} ${m.font}`);
  if (m.disabled !== null || m.color !== m.fg || m.opacity?.join() !== "1,1") wrong.push(`「ログアウト」が --fg の押せる形でない: ${m.disabled} ${m.color} ${m.opacity}`);
  if (m.focused !== "acctbtn") wrong.push(`開くとフォーカスが動く: ${m.focused}`);
  await shoot(page, scene, "account");
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => !document.getElementById("acctmenu").hidden)) wrong.push("Esc で閉じない");
  if (!(await page.evaluate(() => document.getElementById("drawer").classList.contains("open") || document.documentElement.classList.contains("den-dock")))) wrong.push("メニューを閉じる Esc でドロワーまで閉じた");
  return wrong;
}

/**
 * ドロワーの一番下の段の「⚙ 設定」（どの幅でも）。歯車（20px）と「設定」の字を並べた、枠のないボタンを左隅に置く。
 * 一番下の段はドロワーの下端に付き、上に --line の線を引く。フッターにはユーザのアイコンを置かない。違う点を返す。
 */
async function drawerAccountChecks(page) {
  const wrong = [];
  const foot = await page.evaluate(() => {
    const r = (el) => el.getBoundingClientRect();
    const drawer = document.getElementById("drawer");
    const box = drawer.querySelector(".dfoot");
    const btn = document.getElementById("acctbtn");
    if (!box || !btn) return null;
    const icon = btn.querySelector("svg");
    const fs = getComputedStyle(box);
    const f = r(box), b = r(btn), s = r(icon);
    return {
      last: box === drawer.lastElementChild,
      bottom: Math.round(r(drawer).bottom - f.bottom - parseFloat(getComputedStyle(drawer).paddingBottom)),
      line: fs.borderTopColor === window.__color("--line") && fs.borderTopWidth === "1px",
      text: btn.textContent.trim(),
      popup: btn.getAttribute("aria-haspopup"),
      expanded: btn.getAttribute("aria-expanded"),
      svg: `${s.width}x${s.height}`,
      height: b.height,
      left: Math.round(b.left - f.left - parseFloat(fs.paddingLeft)),
      inDrawer: drawer.contains(btn),
      count: document.querySelectorAll("#acctbtn").length,
      close: !!drawer.querySelector(".dclose"),
    };
  });
  if (!foot) return ["ドロワーの一番下の段に「設定」がない"];
  if (!foot.last || foot.bottom !== 0 || !foot.line) wrong.push(`一番下の段がドロワーの下端に --line の線で置かれていない: ${foot.bottom}px`);
  if (foot.text !== "設定" || foot.popup !== "menu" || foot.expanded !== "false") wrong.push(`「設定」の字・メニューの印が違う: ${foot.text} ${foot.popup} ${foot.expanded}`);
  if (foot.svg !== "20x20" || foot.height !== 44) wrong.push(`歯車が 20px でないか、ボタンの高さが 44px でない: ${foot.svg} ${foot.height}`);
  if (foot.left !== 0) wrong.push(`「設定」が左隅にない: ${foot.left}px`);
  if (!foot.inDrawer || foot.count !== 1) wrong.push("「設定」がドロワーに 1 つだけ置かれていない");
  if (foot.close) wrong.push("一番下の段に「閉じる」が残っている");
  return wrong;
}

/** ステータスバーの脇の透明なバーを押すと、下の本文に届くか。 */
async function stripPassesThrough(page) {
  return page.evaluate(() => {
    const bar = document.querySelector(".sb").getBoundingClientRect();
    const hit = document.elementFromPoint(4, bar.top + bar.height / 2);
    return !!hit && !hit.closest("#statusbar");
  });
}

/**
 * カーソルを左上へ逃がす。クリックした所にカーソルが残ると、その下に来たボタン（ドロワーの「閉じる」など）に
 * hover の背景が残るかどうかが撮るたびに変わる。
 */
async function moveAway(page) {
  await page.mouse.move(0, 0);
}

/**
 * 場面を撮り、<場面>-<幅>[-<suffix>].png に書く。hover そのものを撮る場面はないので、毎回カーソルを逃がす。
 * 遷移と animation は止めて撮る（有限のものは終わりの状態に、無限のものは初めの状態にする）ので、回り終えるのを待たなくてよい。
 */
async function shoot(page, scene, suffix) {
  await moveAway(page);
  const name = [scene.name, page.viewportSize().width, suffix].filter((s) => s !== undefined).join("-");
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: "disabled" });
}

await mkdir(OUT, { recursive: true });
let failed = false;

/**
 * 撮る仕事。name は撮る画像の名前の先頭で、場面の指定はこれに前方一致で合わせる。
 * run(browser) は渡されたブラウザで新しい context を開いて撮り、確かめの結果を console.log で出す（仕事ごとに貯めて、並べた順に出す）。
 * 仕事どうしは同時に走るので、外の変数を書き換えない（failed を立てるのはよい）。
 */
const jobs = [];
const job = (name, run) => jobs.push({ name, run });

for (const scene of scenes) {
  for (const width of WIDTHS) job(scene.name, async (browser) => {
    const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    if (scene.avatars) await routeAvatars(context, scene.avatars);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page,{ scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client, folds: scene.folds });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => document.fonts.ready);
    // 人格の一覧が届くまで待つ
    await page.waitForSelector("#dlist .row", { state: "attached" });
    const pickWrong = [];
    // シートを開いて撮る場面。担当を増やすボタンを使う場面も開く
    const open = !!(scene.open || scene.pickOpen || scene.split !== undefined || scene.pick !== undefined);
    if (!(await stripPassesThrough(page))) pickWrong.push("バーの脇の帯が本文への押下を遮っている");
    pickWrong.push(...(await bandChecks(page, scene)).map((w) => `見出しの帯: ${w}`));
    // 1 列では、ステータスバーを置かない
    if (await page.evaluate(() => !!document.querySelector("#statusbar .sline"))) pickWrong.push("1 列の幅にステータスバーがある");
    // シートを開いて形を確かめ、×・暗い所・Esc で閉じる。メニューを開く確かめ（feedChecks）より前に行う
    pickWrong.push(...(await sheetChecks(page, scene)).map((w) => `シート: ${w}`));
    pickWrong.push(...(await feedChecks(page, scene)));
    if (scene.stream) pickWrong.push(...(await streamChecks(page, scene)).map((w) => `流れ: ${w}`));
    if (scene.repeat) pickWrong.push(...(await repeatChecks(page, scene)).map((w) => `まとめた行: ${w}`));
    if (scene.zoom) pickWrong.push(...(await zoomChecks(page, scene)).map((w) => `詳細: ${w}`));
    if (scene.zoomInput) pickWrong.push(...(await zoomInputChecks(page, scene, width)).map((w) => `詳細: ${w}`));
    if (scene.zoomFindings) pickWrong.push(...(await zoomFindingsChecks(page, scene)).map((w) => `詳細: ${w}`));
    // フッターは、どの場面でも「ログ」のタブで始まる
    pickWrong.push(...(await footerChecks(page, scene, width, "log")).map((w) => `ログ: ${w}`));
    // マージ権の場面は、イシューのタブに替えて、見出しのバーの「⚿ なし ⌄」でメニューを開いて確かめる（開いたまま撮る）
    if (scene.merge) {
      await openMergeMenu(page);
      pickWrong.push(...(await mergeChecks(page, scene)).map((w) => `マージ権: ${w}`));
    }
    if (scene.tab === "issues") {
      await page.click("#tab-issues");
      await page.waitForSelector(".worksec");
      if ((await page.evaluate(() => document.activeElement?.id)) !== "tab-issues") pickWrong.push("押したタブからフォーカスが外れる");
      // 選んだタブはコンソールごとに覚える
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#dlist .row", { state: "attached" });
      await page.waitForFunction(() => {
        const sec = document.querySelector(".worksec");
        return !!sec && !sec.textContent.includes("読み込み中");
      });
      pickWrong.push(...(await footerChecks(page, scene, width, "issues")).map((w) => `イシュー: ${w}`));
      pickWrong.push(...(await workChecks(page, scene)));
      pickWrong.push(...(await badgeChecks(page, scene)).map((w) => `札: ${w}`));
      pickWrong.push(...(await authorChecks(page, scene)).map((w) => `作者: ${w}`));
      pickWrong.push(...(await creatorChecks(page, scene)).map((w) => `立てた人格: ${w}`));
      if (scene.mine) pickWrong.push(...(await mineChecks(page, scene)).map((w) => `作業中: ${w}`));
      else if (await page.$("#wmine")) pickWrong.push("作業中がないのに作業中の枠がある");
      if (scene.folds === "default") pickWrong.push(...(await foldChecks(page, scene)).map((w) => `見出しのたたみ: ${w}`));
    }
    if (open) pickWrong.push(...(await openSheet(page)));
    if (open && (scene.fromItems || scene.fromMenu || scene.from)) pickWrong.push(...(await fromChecks(page, scene)).map((w) => `引き継ぎ元: ${w}`));
    if (scene.pickOpen) {
      // ▾ のメニューを開く。ボタンの真上に右端を揃えて出て、シートの見えている所に収まるか、フォーカスを項目へ動かさないかを確かめる
      await page.click("#splitPick");
      await page.waitForSelector("#splitPickMenu:not([hidden])");
      const at = await page.evaluate(() => {
        const box = document.querySelector(".addsplit").getBoundingClientRect();
        const menu = document.getElementById("splitPickMenu").getBoundingClientRect();
        const sheet = document.getElementById("splitSheet").getBoundingClientRect();
        return { right: menu.right - box.right, gap: box.top - menu.bottom, inSheet: menu.top >= sheet.top && menu.bottom <= sheet.bottom && menu.left >= sheet.left && menu.right <= sheet.right, focused: document.activeElement?.id ?? null };
      });
      if (Math.abs(at.right) >= 1) pickWrong.push(`メニューの右端がずれている: ${at.right}px`);
      if (at.gap < 0 || at.gap > 8) pickWrong.push(`メニューがボタンの真上にない: ${at.gap}px`);
      if (!at.inSheet) pickWrong.push("メニューがシートの中に収まっていない");
      if (at.focused !== "splitPick") pickWrong.push(`開くとフォーカスが動く: ${at.focused}`);
    }
    if (scene.split !== undefined) {
      // 名前が空のまま ▾ でグループを選ぶと、理由を出して増やさない（シートは開いたまま。理由の出た形を撮る）
      // ▾ は引き継ぎ元によらず押せる（引き継ぎ元を選んでいても、なしでも）
      const pickOff = () => page.evaluate(() => document.getElementById("splitPick").disabled || [...document.querySelectorAll("#splitPickMenu [data-pick]")].some((b) => b.disabled));
      if (await pickOff()) pickWrong.push("引き継ぎ元が「なし」なのに ▾ かその項目を押せない");
      if (scene.from) {
        await page.click("#splitFrom");
        await page.click(`#splitFromMenu [data-from="${scene.from}"]`);
        if (await pickOff()) pickWrong.push("引き継ぎ元を選んでいると ▾ かその項目を押せない");
        await page.click("#splitFrom");
        await page.click('#splitFromMenu [data-from=""]');
      }
      const n = await page.evaluate(() => window.__calls.length);
      await page.click("#splitPick");
      await page.click(`#splitPickMenu [data-pick="${scene.split}"]`);
      await page.waitForSelector('#splitForm .err[role="alert"]', { state: "attached" });
      const s = await page.evaluate((n) => ({
        focused: document.activeElement?.id ?? null,
        menu: !document.getElementById("splitPickMenu").hidden,
        err: document.querySelector("#splitForm .err")?.textContent ?? null,
        split: window.__calls.slice(n).some((c) => c.tool === "split"),
      }), n);
      // コンソールが自分でフォーカスを動かすのは、担当の名前のフィールドだけ
      if (s.focused !== "splitName") pickWrong.push(`名前が空のままグループを選んでも、名前の欄へフォーカスしない: ${s.focused}`);
      if (s.menu) pickWrong.push("グループを選んでもメニューが閉じない");
      if (s.err !== "担当の名前を入れてください") pickWrong.push(`名前が空のままグループを選んだときの理由が違う: ${s.err}`);
      if (s.split) pickWrong.push("名前が空なのに担当を増やした");
      if (!(await page.$("#splitSheet"))) pickWrong.push("名前が空なのにシートが閉じた");
    }
    await shoot(page, scene);
    if (scene.flagOp) pickWrong.push(...(await flagChecks(page, scene)).map((w) => `要約の印: ${w}`));
    if (scene.scroll) pickWrong.push(...(await scrollChecks(page, scene)).map((w) => `流れのスクロール: ${w}`));
    if (scene.pickOpen) {
      // Esc はメニューだけを閉じ、シートは開いたまま
      await page.keyboard.press("Escape");
      if (await page.evaluate(() => !document.getElementById("splitPickMenu").hidden)) pickWrong.push("Esc で閉じない");
      if (await page.evaluate(() => !document.getElementById("splitSheet"))) pickWrong.push("メニューを閉じる Esc でシートまで閉じた");
      await page.click("#splitPick");
      await page.click("#sheetTitle");
      if (await page.evaluate(() => !document.getElementById("splitPickMenu").hidden)) pickWrong.push("外を押しても閉じない");
      // 項目にフォーカスがあるときの Esc は、メニューを閉じて ▾ にフォーカスを戻す
      await page.click("#splitPick");
      await page.focus("#splitPick-0");
      await page.keyboard.press("Escape");
      if ((await page.evaluate(() => document.activeElement?.id ?? null)) !== "splitPick") pickWrong.push("項目にフォーカスがあるときの Esc で、▾ にフォーカスが戻らない");
    }
    // 担当の名前を打つ。撮った後に打ち、画像は変えない
    if (scene.split !== undefined) pickWrong.push(...(await typingChecks(page, "#splitName", "担当の名前")));
    // 名前を入れて ▾ でグループを選ぶと、すぐそのグループで増やし、シートを閉じる。後ろを操作する確かめの前に、シートを閉じる
    if (scene.split !== undefined) pickWrong.push(...(await pickSplitChecks(page, scene)));
    else if (open) pickWrong.push(...(await closeSheet(page)));
    if (scene.feedOpen) pickWrong.push(...(await feedOperate(page, scene)));
    if (scene.mergeOp) pickWrong.push(...(await mergeOperate(page, scene, context)).map((w) => `マージ権: ${w}`));
    if (scene.acceptOp) pickWrong.push(...(await acceptOperate(page, scene)).map((w) => `受け入れ: ${w}`));
    // 自分の操作は、見出しのバーの人格のメニューから行う。撮った後に押す
    if (scene.own) pickWrong.push(...(await ownActChecks(page, scene)).map((w) => `自分の操作: ${w}`));
    if (scene.nap) pickWrong.push(...(await napChecks(page, scene)).map((w) => `ひと眠り: ${w}`));
    if (scene.retire) pickWrong.push(...(await retireChecks(page, scene)).map((w) => `おいとま: ${w}`));
    const bad = await overflow(page);
    const wrong = [...pickWrong];

    // 開いても「閉じる」へフォーカスを動かさない
    wrong.push(...(await openDrawer(page)));
    if (scene.menu) {
      await page.click("[data-filter-toggle]");
      await shoot(page, scene, "menu");
      await page.keyboard.press("Escape");
    }
    if (scene.filter) {
      await page.click("[data-filter-toggle]");
      await page.click(`[data-filter="${scene.filter}"]`);
    }
    if (scene.group !== undefined) {
      await page.click("[data-filter-toggle]");
      await page.click(`[data-group="${scene.group}"]`);
    }
    await shoot(page, scene, "drawer");
    if (scene.account) wrong.push(...(await accountChecks(page, scene, width)).map((w) => `アカウント: ${w}`));
    wrong.push(...(await buildChecks(page, scene)));
    wrong.push(...(await liaisonChecks(page, scene)).map((w) => `連絡係: ${w}`));
    wrong.push(...(await supportChecks(page, scene)).map((w) => `サポート: ${w}`));
    wrong.push(...(await groupChecks(page, scene)));
    if (scene.rows) {
      const rows = await drawerRows(page);
      if (rows.join() !== scene.rows.join()) wrong.push(`ドロワーの行が違う: ${rows.join(", ")}`);
    }
    bad.push(...(await overflow(page)));
    wrong.push(...(await drawerLook(page, scene)).map((w) => `ドロワーの行: ${w}`));
    if (scene.power) wrong.push(...(await powerChecks(page, scene)).map((w) => `電源のボタン: ${w}`));
    // 日記を待つ行を確かめ、担当が一覧に出た形に替える（一覧を書き換えるので、ドロワーの確かめの後に行う）
    if (scene.wait) wrong.push(...(await waitChecks(page, scene)).map((w) => `日記を待つ行: ${w}`));
    // 人格の最終活動を書き換えるので、撮り終えた後に確かめる。ドロワーの行を数えるので、検索語を打つ前に行う
    if (scene.open) wrong.push(...(await keyedChecks(page)));
    // ドロワーの検索語を打つ。撮った後に打ち、画像は変えない
    if (scene.split !== undefined) {
      await page.click("[data-toggle-search]");
      wrong.push(...(await typingChecks(page, "#q", "ドロワーの検索")));
    }
    // 撮り終えた最後に、シートを開き直して確かめる
    if (scene.split !== undefined) wrong.push(...(await withSheet(page, () => splitErrorChecks(page))));

    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 大きな画面（den-large。0.875 倍）の、担当を増やすシートの引き継ぎ元のメニュー（#678）。画面に固定して置くメニューが、倍率をかけても
// 行の真上に右端を揃えて開き、画面の中に収まるか。team-sheet-large-<幅>-from-menu を撮る
{
  const base = scenes.find((s) => s.name === "team-sheet");
  for (const { width, height } of [{ width: 1440, height: 960 }, { width: 360, height: 800 }]) job("team-sheet-large", async (browser) => {
    const viewport = { width, height };
    const context = await browser.newContext({ viewport, screen: LARGE_SCREEN, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const scene = { ...base, name: "team-sheet-large" };
    await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector("#dlist .row", { state: "attached" });
    const wrong = [];
    if (!(await page.evaluate(() => document.documentElement.classList.contains("den-large")))) wrong.push("大きな画面（den-large）になっていない");
    wrong.push(...(await openSheet(page)));
    await page.click("#splitFrom");
    await page.waitForSelector("#splitFromMenu:not([hidden])");
    const at = await page.evaluate(() => {
      const z = document.documentElement.currentCSSZoom || 1;
      const r = document.getElementById("splitFrom").getBoundingClientRect();
      const m = document.getElementById("splitFromMenu").getBoundingClientRect();
      return { right: Math.round(m.right - r.right), gap: (r.top - m.bottom) / z, seen: m.top >= 0 && m.bottom <= innerHeight && m.left >= 0 };
    });
    if (Math.abs(at.right) > 1 || at.gap < 0 || at.gap > 8 || !at.seen) wrong.push(`メニューが行の真上に右端を揃えて画面の中に開いていない: ${JSON.stringify(at)}`);
    await shoot(page, scene, "from-menu");
    const ok = errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} team-sheet-large ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 人格のメニューの「チャットを開く」と「近日の記録」（#418）。sessions は get_persona の前のセッションの記録（新しい順）。
// recent-<明暗>-<幅>: オンラインのメインで「近日の記録」を押し、右に出したサブメニューを撮る（444px は右に並べ、360px は元のメニューに重ねる）。
// recent-large-light-<幅>: 大きな画面（den-large）の 1440×960 と、幅 360px のウィンドウ（右端の近くに出るので重ねる）。画面の右端から 8px 内側に収まるか。
// recent-none-<明暗>-444: オフラインで前のセッションのない担当。「チャットを開く」と「近日の記録」を灰色で押せなくする。
// recent-nourl-<明暗>-444: オフラインの担当の今のセッション（ended_at が null）に URL がなく、灰色で押せない項目にする。始まりの分からない記録は替えた時刻で、どちらも分からない記録は出さない
{
  const base = scenes.find((s) => s.name === "normal");
  const dayAt = (daysBack, h, m) => {
    const d = new Date();
    d.setDate(d.getDate() - daysBack);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  const ymd = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  };
  const rec = (n, started, ended, url = `https://claude.ai/code/session_${n}`) => ({ session_id: `prev-${n}`, url, started_at: started, ended_at: ended });
  const H = 3_600_000;
  const full = [
    rec(1, dayAt(0, 9, 10), dayAt(0, 9, 10) + H),
    rec(2, dayAt(0, 0, 40), dayAt(0, 9, 10)),
    rec(3, dayAt(1, 15, 0), dayAt(0, 0, 40)),
    rec(4, dayAt(2, 11, 0), dayAt(1, 15, 0)),
    rec(5, dayAt(3, 10, 0), dayAt(2, 11, 0)),
    rec(6, dayAt(4, 10, 0), dayAt(3, 10, 0)),
    // 7 件目は出さない（6 件まで）
    rec(7, dayAt(5, 10, 0), dayAt(4, 10, 0)),
  ];
  const fullWant = ["今日 09:10", "今日 00:40", "昨日", "一昨日", ymd(dayAt(3, 10, 0)), ymd(dayAt(4, 10, 0))].map((name, i) => ({ name, url: full[i].url }));
  const offliner = { state: "offline", session_url: null };
  const withPersona = (id, patch) => ({ ...base.payloads, personas: base.payloads.personas.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const nourl = [
    rec(8, dayAt(0, 8, 5), null, null),
    rec(9, null, dayAt(1, 20, 0)),
    rec(10, null, null),
  ];
  const cases = [
    ...["light", "dark"].flatMap((colorScheme) => [444, 360].map((width) => ({
      name: `recent-${colorScheme}`, colorScheme, width, scope: "den", payloads: withPersona("den", { sessions: full }), chat: "https://claude.ai/code/example", items: fullWant,
    }))),
    // 大きな画面（den-large。0.875 倍）。1440×960 では右に並べ、大きな画面の幅 360px のウィンドウ（コンソールの幅 411px）では右端の近くに出るので元のメニューに重ねる。
    // どちらも画面の右端から 8px（画面の座標では 8 × 0.875px）内側に収める
    ...[{ width: 1440, height: 960 }, { width: 360, height: 800 }].map(({ width, height }) => ({
      name: "recent-large-light", colorScheme: "light", width, height, screen: LARGE_SCREEN, scope: "den", payloads: withPersona("den", { sessions: full }), chat: "https://claude.ai/code/example", items: fullWant,
    })),
    ...["light", "dark"].map((colorScheme) => ({ name: `recent-none-${colorScheme}`, colorScheme, width: 444, scope: "den--デザイン", payloads: withPersona("den--デザイン", { ...offliner, sessions: [] }), chat: null, items: [] })),
    ...["light", "dark"].map((colorScheme) => ({
      name: `recent-nourl-${colorScheme}`, colorScheme, width: 444, scope: "den--デザイン", payloads: withPersona("den--デザイン", { ...offliner, sessions: nourl }), chat: null,
      items: [{ name: "今日", url: null }, { name: "昨日", url: nourl[1].url }],
    })),
  ];
  for (const c of cases) job(c.name, async (browser) => {
    const viewport = { width: c.width, height: c.height ?? 800 };
    const context = await browser.newContext({ viewport, screen: c.screen ?? viewport, deviceScaleFactor: 2, colorScheme: c.colorScheme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: c.scope, payloads: c.payloads });
    await page.goto(pageOf(c), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector("#dlist .row", { state: "attached" });
    // 詳細（sessions）が届くまで待つ
    await page.waitForFunction(() => window.__calls.some((x) => x.tool === "push:persona"));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const wrong = [];
    if (!!c.screen !== (await page.evaluate(() => document.documentElement.classList.contains("den-large")))) wrong.push(`大きな画面（den-large）かが違う: ${!c.screen}`);
    await page.click("#personaPick");
    const m = await page.evaluate(() => {
      const menu = document.getElementById("personaMenu");
      const chat = document.getElementById("pact-chat");
      const recent = document.getElementById("pact-recent");
      const model = document.getElementById("pact-model");
      const kids = [...menu.children];
      return {
        items: kids.filter((el) => el.getAttribute("role") === "menuitem").map((el) => el.textContent.trim()),
        // 「近日の記録」の次に「モデル」、その次に区切り線、その後に状態に応じた操作
        sep: kids[kids.indexOf(recent) + 1] === model && kids[kids.indexOf(model) + 1]?.getAttribute("role") === "separator",
        chat: { tag: chat.tagName, href: chat.getAttribute("href"), target: chat.getAttribute("target"), rel: chat.getAttribute("rel"), disabled: chat.disabled === true, ext: !!chat.querySelector("svg") },
        recent: { disabled: recent.disabled, popup: recent.getAttribute("aria-haspopup"), expanded: recent.getAttribute("aria-expanded"), arrow: !!recent.querySelector("svg") },
        // 押せない項目は灰色（--muted）
        grey: [chat, recent].filter((el) => el.disabled).every((el) => getComputedStyle(el).color === window.__color("--muted")),
      };
    });
    if (!m.grey) wrong.push("押せない「チャットを開く」か「近日の記録」が灰色（--muted）でない");
    if (m.items.slice(0, 2).join() !== "チャットを開く,近日の記録" || !m.sep) wrong.push(`人格のメニューの並びが違う: ${m.items.join()}（区切り線 ${m.sep}）`);
    if (c.chat) {
      if (m.chat.tag !== "A" || m.chat.href !== c.chat || m.chat.target !== "_blank" || m.chat.rel !== "noopener" || !m.chat.ext) wrong.push(`「チャットを開く」が稼働中のセッションを別のタブで開くリンクでない: ${JSON.stringify(m.chat)}`);
    } else if (m.chat.tag !== "BUTTON" || !m.chat.disabled || m.chat.href) wrong.push(`稼働中のセッションがないのに「チャットを開く」を押せる: ${JSON.stringify(m.chat)}`);
    if (m.recent.disabled !== (c.items.length === 0) || m.recent.popup !== "menu" || m.recent.expanded !== "false" || !m.recent.arrow) wrong.push(`「近日の記録」の形が違う: ${JSON.stringify(m.recent)}`);
    if (c.items.length) {
      await page.click("#pact-recent");
      await page.waitForSelector("#recentMenu:not([hidden])");
      const s = await page.evaluate(() => {
        const menu = document.getElementById("personaMenu").getBoundingClientRect();
        const item = document.getElementById("pact-recent").getBoundingClientRect();
        const sub = document.getElementById("recentMenu");
        const r = sub.getBoundingClientRect();
        const first = sub.querySelector('[role="menuitem"]').getBoundingClientRect();
        const pick = getComputedStyle(document.getElementById("pact-recent")).backgroundColor;
        return {
          items: [...sub.querySelectorAll('[role="menuitem"]')].map((el) => ({ name: el.textContent.trim(), url: el.tagName === "A" ? el.getAttribute("href") : null, disabled: el.tagName === "BUTTON" && el.disabled, target: el.getAttribute("target"), ext: !!el.querySelector("svg") })),
          // 1 つ目の項目を「近日の記録」と同じ高さに置く
          top: Math.round(first.top - item.top),
          right: r.right, left: r.left, menuRight: menu.right, itemRight: item.right,
          // 画面の座標で、画面の右端から 8px 内側（大きな画面では 8 × 倍率）
          room: window.innerWidth - 8 * (document.documentElement.currentCSSZoom || 1),
          expanded: document.getElementById("pact-recent").getAttribute("aria-expanded"),
          picked: pick !== "rgba(0, 0, 0, 0)",
          focused: document.activeElement?.id ?? null,
        };
      });
      const got = s.items.map((i) => ({ name: i.name, url: i.url }));
      if (JSON.stringify(got) !== JSON.stringify(c.items)) wrong.push(`近日の記録の項目が違う: ${JSON.stringify(got)}`);
      if (!s.items.every((i) => i.ext && (i.url ? i.target === "_blank" : i.disabled))) wrong.push(`近日の記録の項目が、別のタブで開く ↗ のリンクか、押せない項目でない: ${JSON.stringify(s.items)}`);
      if (Math.abs(s.top) > 1) wrong.push(`サブメニューの 1 つ目が「近日の記録」と同じ高さにない: ${s.top}px`);
      if (s.right > s.room + 0.5) wrong.push(`サブメニューが画面の右端から 8px 内側に収まっていない: ${s.right}（${s.room}）`);
      // 幅が足りれば「近日の記録」の右に並べ、足りなければ元のメニューに重ねる
      const fits = s.itemRight + (s.right - s.left) <= s.room + 0.5;
      if (fits && Math.abs(s.left - s.itemRight) > 0.5) wrong.push(`幅が足りるのに、サブメニューが「近日の記録」の右に出ない: ${s.left}（${s.itemRight}）`);
      if (!fits && !(s.left < s.menuRight)) wrong.push("幅が足りないのに、サブメニューが元のメニューに重ならない");
      // 重ねるときは、左へずらしすぎない（右端を画面の右端から 8px 内側に付ける）
      if (!fits && Math.abs(s.right - s.room) > 1) wrong.push(`重ねたサブメニューの右端が、画面の右端から 8px 内側にない: ${s.right}（${s.room}）`);
      if (c.width !== 360 && !fits) wrong.push(`幅 ${c.width}px でサブメニューが右に並ばない`);
      if (c.width === 360 && fits) wrong.push("幅 360px でサブメニューを重ねていない");
      if (s.expanded !== "true" || !s.picked) wrong.push(`開いている間の「近日の記録」が aria-expanded と地の色を持たない: ${JSON.stringify(s)}`);
      const over = await overflow(page);
      if (over.length) wrong.push(`横スクロール: ${[...new Set(over)].join(", ")}`);
      await shoot(page, c);
      // Esc はサブメニューだけを閉じ、項目にフォーカスがあれば「近日の記録」に戻す。次の Esc で人格のメニューを閉じる
      await page.focus("#recentMenu [role='menuitem']");
      await page.keyboard.press("Escape");
      const e1 = await page.evaluate(() => ({ sub: !document.getElementById("recentMenu").hidden, menu: !document.getElementById("personaMenu").hidden, focused: document.activeElement?.id ?? null }));
      if (e1.sub || !e1.menu || e1.focused !== "pact-recent") wrong.push(`Esc でサブメニューだけが閉じない: ${JSON.stringify(e1)}`);
      await page.keyboard.press("Escape");
      if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("2 度目の Esc で人格のメニューが閉じない");
      // 外を押すと、サブメニューごとメニューを閉じる。開き直すとサブメニューは閉じた形から
      await page.click("#personaPick");
      await page.click("#pact-recent");
      await page.mouse.click(c.width / 2, 700);
      if (await page.evaluate(() => !document.getElementById("personaMenu").hidden || !document.getElementById("recentMenu").hidden)) wrong.push("外を押しても、サブメニューごとメニューが閉じない");
      await page.click("#personaPick");
      if (await page.evaluate(() => !document.getElementById("recentMenu").hidden)) wrong.push("メニューを開き直すと、サブメニューが開いたまま");
      // リンクを選ぶと、サブメニューごとメニューを閉じる（ページは移らない。別のタブは開かせない）
      const link = c.items.findIndex((i) => i.url);
      if (link >= 0) {
        await page.click("#pact-recent");
        await page.evaluate(() => window.addEventListener("click", (e) => { if (e.target.closest("a")) e.preventDefault(); }, { capture: true, once: true }));
        await page.click(`#recentMenu [role='menuitem'] >> nth=${link}`);
        if (await page.evaluate(() => !document.getElementById("personaMenu").hidden || !document.getElementById("recentMenu").hidden)) wrong.push("前のセッションのリンクを選んでも、サブメニューごとメニューが閉じない");
      }
      if (c.chat) {
        if (await page.evaluate(() => document.getElementById("personaMenu").hidden)) await page.click("#personaPick");
        await page.evaluate(() => window.addEventListener("click", (e) => { if (e.target.closest("a")) e.preventDefault(); }, { capture: true, once: true }));
        await page.click("#pact-chat");
        if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("「チャットを開く」を選んでも、メニューが閉じない");
      }
    } else {
      // 押せない「近日の記録」を押しても、サブメニューは出ない
      await page.click("#pact-recent", { force: true });
      if (await page.evaluate(() => !document.getElementById("recentMenu").hidden)) wrong.push("前のセッションがないのにサブメニューが出る");
      await shoot(page, c);
    }
    const ok = errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${c.name} ${c.width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 人格のメニューの「モデル」（#1007）。「近日の記録」の下に置き、右に今の指定と ›。指定なしなら、プロファイルの既定のモデルの名前（プロファイルに model がなければ「既定」）。
// 押すと右にサブメニュー（既定・区切り線・Fable・Opus・Sonnet・Haiku）を出し、今の指定にチェックを付ける。「既定」は、プロファイルに model があれば「既定（Opus）」のように添える。
// model-<明暗>-<幅>: Fable を指定したオンラインのメイン（プロファイルは opus）。メニュー（-menu）とサブメニュー（-sub）を撮り、Opus を選ぶと set_model を呼んでメニューを閉じ、右の指定が Opus に替わるか。
// model-none-light-<幅>: 指定のない人格（プロファイルは opus）。右は「Opus」で、サブメニューの「既定（Opus）」にチェック。
// model-none-bare-light-360: 指定がなく、プロファイルにも model がない人格。右もサブメニューも「既定」だけ。
{
  const base = scenes.find((s) => s.name === "normal");
  const withPersona = (id, patch) => ({ ...base.payloads, personas: base.payloads.personas.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const menuCases = [
    ...["light", "dark"].flatMap((colorScheme) => [360, 700].map((width) => ({ name: `model-${colorScheme}`, colorScheme, width, model: "fable", profile: "opus", value: "Fable", head: "既定（Opus）", checked: "Fable" }))),
    ...[360, 700].map((width) => ({ name: "model-none-light", colorScheme: "light", width, model: null, profile: "opus", value: "Opus", head: "既定（Opus）", checked: "既定（Opus）" })),
    { name: "model-none-bare-light", colorScheme: "light", width: 360, model: null, profile: null, value: "既定", head: "既定", checked: "既定" },
  ];
  for (const c of menuCases) job(c.name, async (browser) => {
    const context = await browser.newContext({ viewport: { width: c.width, height: 800 }, deviceScaleFactor: 2, colorScheme: c.colorScheme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: "den", payloads: withPersona("den", { model: c.model, profile_model: c.profile }) });
    await page.goto(pageOf({ scope: "den" }), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector("#dlist .row", { state: "attached" });
    const wrong = [];
    await page.click("#personaPick");
    const m = await page.evaluate(() => {
      const item = document.getElementById("pact-model");
      const kids = [...document.getElementById("personaMenu").children];
      const recent = document.getElementById("pact-recent");
      return {
        after: kids[kids.indexOf(recent) + 1] === item,
        label: item.querySelector("span").textContent,
        value: item.querySelector(".pmv")?.textContent ?? null,
        valueGrey: item.querySelector(".pmv") ? getComputedStyle(item.querySelector(".pmv")).color === window.__color("--muted") : false,
        arrow: !!item.querySelector("svg"),
        popup: item.getAttribute("aria-haspopup"),
        expanded: item.getAttribute("aria-expanded"),
      };
    });
    if (!m.after) wrong.push("「モデル」が「近日の記録」のすぐ下にない");
    if (m.label !== "モデル" || m.value !== c.value || !m.valueGrey || !m.arrow || m.popup !== "menu" || m.expanded !== "false") wrong.push(`「モデル」の形が違う: ${JSON.stringify(m)}`);
    await shoot(page, c, "menu");
    await page.click("#pact-model");
    await page.waitForSelector("#modelMenu:not([hidden])");
    const s = await page.evaluate(() => {
      const sub = document.getElementById("modelMenu");
      const item = document.getElementById("pact-model").getBoundingClientRect();
      const first = sub.querySelector("button").getBoundingClientRect();
      const r = sub.getBoundingClientRect();
      return {
        items: [...sub.querySelectorAll("button")].map((b) => ({ name: b.querySelector("span").textContent, role: b.getAttribute("role"), checked: b.getAttribute("aria-checked"), mark: getComputedStyle(b.querySelector(".ck svg")).visibility })),
        // 子の並び（項目は名前、区切り線は「—」）
        kids: [...sub.children].map((k) => (k.matches(".pmsep[role=separator]") ? "—" : k.querySelector("span")?.textContent)),
        top: Math.round(first.top - item.top),
        right: r.right,
        room: window.innerWidth - 8,
        expanded: document.getElementById("pact-model").getAttribute("aria-expanded"),
        recent: !document.getElementById("recentMenu").hidden,
      };
    });
    const order = [c.head, "—", ...MODEL_CHOICES.map((m) => m.label)];
    if (s.kids.join() !== order.join()) wrong.push(`サブメニューの並びが違う: ${s.kids.join()}`);
    const checked = s.items.filter((i) => i.checked === "true").map((i) => i.name);
    if (checked.join() !== c.checked) wrong.push(`チェックの付いた項目が違う: ${checked.join()}`);
    if (!s.items.every((i) => i.role === "menuitemradio" && (i.checked === "true") === (i.mark === "visible"))) wrong.push(`チェックの見た目が aria-checked と合わない: ${JSON.stringify(s.items)}`);
    if (Math.abs(s.top) > 1) wrong.push(`サブメニューの 1 つ目が「モデル」と同じ高さにない: ${s.top}px`);
    if (s.right > s.room + 0.5) wrong.push(`サブメニューが画面の右端から 8px 内側に収まっていない: ${s.right}（${s.room}）`);
    if (s.expanded !== "true" || s.recent) wrong.push(`開いている間の「モデル」の形が違う: ${JSON.stringify(s)}`);
    const over = await overflow(page);
    if (over.length) wrong.push(`横スクロール: ${[...new Set(over)].join(", ")}`);
    await shoot(page, c, "sub");
    // 人格が処理中（項目を押せない）なら、チェックの付いた項目もほかと同じ灰色。見た目（CSS）だけを確かめるので、押せない形にして色を比べ、元に戻す
    const grey = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll("#modelMenu button")];
      buttons.forEach((b) => (b.disabled = true));
      const colors = buttons.map((b) => ({ checked: b.getAttribute("aria-checked") === "true", color: getComputedStyle(b).color, mark: getComputedStyle(b.querySelector(".ck")).color }));
      buttons.forEach((b) => (b.disabled = false));
      return { colors, muted: window.__color("--muted") };
    });
    if (!grey.colors.every((x) => x.color === grey.muted && x.mark === grey.muted)) wrong.push(`処理中のサブメニューで灰色にならない項目がある: ${JSON.stringify(grey)}`);
    // Esc はサブメニューだけを閉じる
    await page.focus("#modelMenu button");
    await page.keyboard.press("Escape");
    const e1 = await page.evaluate(() => ({ sub: !document.getElementById("modelMenu").hidden, menu: !document.getElementById("personaMenu").hidden, focused: document.activeElement?.id ?? null }));
    if (e1.sub || !e1.menu || e1.focused !== "pact-model") wrong.push(`Esc でサブメニューだけが閉じない: ${JSON.stringify(e1)}`);
    // Opus を選ぶと set_model を呼び、メニューを閉じる。開き直すと右の指定が Opus
    await page.click("#pact-model");
    await page.click("#modelMenu [data-model='opus']");
    await page.waitForFunction(() => window.__calls.some((x) => x.tool === "set_model"));
    const call = await page.evaluate(() => window.__calls.find((x) => x.tool === "set_model").input);
    if (call.id !== "den" || call.model !== "opus") wrong.push(`set_model の引数が違う: ${JSON.stringify(call)}`);
    if (await page.evaluate(() => !document.getElementById("personaMenu").hidden)) wrong.push("モデルを選んでもメニューが閉じない");
    await page.waitForFunction(() => document.querySelector("#pact-model .pmv")?.textContent === "Opus").catch(() => wrong.push("選んだ後に右の指定が Opus にならない"));
    // 今の指定を選び直しても呼ばない
    await page.click("#personaPick");
    await page.click("#pact-model");
    await page.click("#modelMenu [data-model='opus']");
    await page.evaluate(() => new Promise((r) => setTimeout(r, 100)));
    if (await page.evaluate(() => window.__calls.filter((x) => x.tool === "set_model").length !== 1)) wrong.push("今の指定を選び直しても set_model を呼ぶ");
    const ok = errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${c.name} ${c.width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// おいとまの確認を、ペインを並べる幅（1000px。真ん中のダイアログ）でも撮る（retire-wide-1000-retire-ask、retire-dark-wide-1000-retire-ask）
for (const base of scenes.filter((s) => s.retire)) {
  const scene = { ...base, name: base.name.replace(/^retire/, "retire-wide").replace(/-wide-dark$/, "-dark-wide") };
  job(scene.name, async (browser) => {
    const width = 1000;
    const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector("#dlist .row", { state: "attached" });
    const wrong = [];
    if (await page.evaluate(() => !document.documentElement.classList.contains("den-cols"))) wrong.push("面を並べる幅にならない");
    wrong.push(...(await retireChecks(page, scene)).map((w) => `おいとま: ${w}`));
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// HTTP サーバーのコンソール（/p/<id>）。ペインを並べる幅（1000px）では、ステータスバー（セッション名のリンクを含む）を確かめる。
// web: ドロワーの一番下の段の「⚙ 設定」（web-<幅>-drawer）と、アカウントのメニュー（web-<幅>-account）を撮る。幅の広い画面は、本文の幅が広い 1000px でも撮る。
// web-session-*: ステータスバーのセッション名の、session_url のあるとき（リンク）とないときを、明暗で撮る（web-session-<…>-1000）
const WEB_SCENES = [
  { ...scenes.find((s) => s.name === "normal"), name: "web", widths: [...WIDTHS, 1000] },
  ...scenes.filter((s) => s.name.startsWith("session-")).map((s) => ({ ...s, name: `web-${s.name}`, account: false, widths: [1000] })),
  // web-info-900: 長いリポジトリ名とディレクトリを、ステータスバーで末尾を省く。
  // web-name-long-*-900・-883: 名前の長い担当の、2 列の見出しのバー。883 は Fold を開いた大きさ（883×852）。名前の省き方は場面の nameCut、絞り込みと「ログ | イシュー」の切り替えの間は 48px
  { ...scenes.find((s) => s.name === "info"), name: "web-info", account: false, widths: [900], statusCut: true },
  ...scenes.filter((s) => s.name.startsWith("name-long")).map((s) => ({ ...s, name: `web-${s.name}`, account: false, widths: [900, 883], heights: { 883: 852 }, band: true })),
  // web-liaison-*: ドロワーの連絡係の行（HTTP サーバーでも、押して人格の画面へ移らない。daemon.liaison が null なら出さない）
  // web-liaison-support-*: サポートの行は 360px に加えて 1440px（一覧を出したまま）でも撮る。-here はサポートの画面（表示中の行の地と左端の線）
  ...scenes.filter((s) => s.name.startsWith("liaison-")).map((s) => ({ ...s, name: `web-${s.name}`, account: false, widths: s.support ? [360, 1440] : WIDTHS, liaisonDrawer: true })),
  ...scenes.filter((s) => s.support).map((s) => ({ ...s, scope: "_support", name: `web-${s.name}-here`, account: false, widths: [1440], liaisonDrawer: true })),
];
for (const scene of WEB_SCENES) {
  for (const width of scene.widths) job(scene.name, async (browser) => {
    const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
    const context = await browser.newContext({ viewport: { width, height: scene.heights?.[width] ?? 800 }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    await context.addInitScript(colorHelper);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const wrong = width >= WIDE_W ? (await statusChecks(page, scene)).map((w) => `ステータスバー: ${w}`) : [];
    if (scene.band) wrong.push(...(await bandChecks(page, scene)).map((w) => `見出しの帯: ${w}`));
    if (scene.account) {
      wrong.push(...(await openDrawer(page)));
      await shoot(page, scene, "drawer");
      wrong.push(...(await accountChecks(page, scene)).map((w) => `アカウント: ${w}`));
    } else if (scene.liaisonDrawer) {
      wrong.push(...(await openDrawer(page)));
      await shoot(page, scene, "drawer");
      wrong.push(...(await liaisonChecks(page, scene)).map((w) => `連絡係: ${w}`));
      wrong.push(...(await drawerLook(page, scene)).map((w) => `ドロワーの行: ${w}`));
      wrong.push(...(await supportChecks(page, scene)).map((w) => `サポート: ${w}`));
    } else await shoot(page, scene);
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    await web.close();
  });
}

/**
 * コンソールが初めて内容を描いたフレーム（ページに書いた空の区域に、コンソールが内容を描いた最初のフレーム）の様子を window.__firstFrame に残す。
 * requestAnimationFrame はフレームを描く直前に呼ばれるので、そのフレームに出る内容を読む。
 */
function firstFrameProbe() {
  const look = () => {
    const view = document.getElementById("view");
    if (!view || !view.firstElementChild) return requestAnimationFrame(look);
    const text = (sel) => [...document.querySelectorAll(sel)].map((el) => el.textContent.trim());
    window.__firstFrame = {
      name: text("#bhead .bpn .bnm")[0] ?? null,
      events: text("#flow .stream li"),
      issues: text(".worksec .wrow .wn"),
      zoom: text(".zcol .ztl li[data-seq] .zttl"),
      zoomMarked: document.querySelector(".zcol .ztl li.sel")?.dataset.seq ?? null,
      loading: document.body.innerText.includes("読み込んでいます"),
      body: document.body.innerText.slice(0, 400),
    };
  };
  requestAnimationFrame(look);
}

// 最初の表示の内容を埋め込んだページ（web-initial-<幅>）。den からの変化の通知を 4 秒遅らせ、開いた直後の最初の描画に、
// 人格の名前・記録・イシューの一覧（3 列）・詳細が出ていて、「読み込んでいます」が出ないことを確かめて撮る。
// アドレスに詳細の中心（at）があれば、その記録を中心にした詳細も最初の描画に出る（web-initial-at-1440）。
// 埋め込みのない形（den が内容を読めなかった）では、今と同じく読み込みの段を出し、変化の通知が届いたら描く（web-initial-none-1440）。
{
  const base = scenes.find((s) => s.name === "issues");
  const event = (seq, min, text) => ({ seq, at: Date.now() - min * 60_000, kind: "den", text, tags: ["den"] });
  const events = [event(14, 2, "PR #96 のレビューを頼んだ"), event(12, 9, "issue #53 に取りかかった"), event(10, 30, "新しいセッションを始めた")];
  const payloads = { ...base.payloads, personas: base.payloads.personas.map((p) => (p.id === "den" ? { ...p, events } : p)) };
  const cases = [
    { name: "web-initial", width: 1440, embed: true, query: "" },
    { name: "web-initial", width: 360, embed: true, query: "" },
    { name: "web-initial-at", width: 1440, embed: true, query: "?view=detail&at=12" },
    { name: "web-initial-none", width: 1440, embed: false, query: "" },
  ];
  for (const c of cases) job(c.name, async (browser) => {
    const web = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(payloads) });
    web.control.embed = c.embed;
    web.control.eventsDelay = 4000;
    // 1440px は大きな画面（Windows の 1440×960。0.875 倍で描き、ドロワーを出しても 3 列）
    const wideScreen = c.width > 1000;
    const context = await browser.newContext({ viewport: { width: c.width, height: wideScreen ? 960 : 800 }, ...(wideScreen ? { screen: LARGE_SCREEN, hasTouch: false } : {}), deviceScaleFactor: 2 });
    await context.addInitScript(colorHelper);
    await context.addInitScript(firstFrameProbe);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const started = Date.now();
    await page.goto(`${web.origin}/p/den${c.query}`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__firstFrame);
    const first = await page.evaluate(() => window.__firstFrame);
    const wrong = [];
    const wide = c.width >= WIDE_W;
    if (c.embed) {
      await page.evaluate(() => document.fonts.ready);
      // 撮るのは、変化の通知が届く前（埋め込んだ内容だけで描いた形）
      await page.screenshot({ path: `${OUT}/${c.name}-${c.width}.png`, animations: "disabled" });
      if (Date.now() - started >= 4000) wrong.push("変化の知らせが届く前に撮れなかった");
      if (first.loading) wrong.push(`最初の描画に「読み込んでいます」が出ている: ${first.body}`);
      if (first.name !== "den") wrong.push(`最初の描画に人格の名前がない: ${first.name}`);
      for (const e of events) if (!first.events.some((t) => t.includes(e.text))) wrong.push(`最初の描画のログに「${e.text}」がない`);
      // どの issue も閉じない PR（#97、#98）は、初めはたたんだ「イシューなし PR」の下にあって出ない
      if (wide && first.issues.join() !== ["#90", "#91", "#96", "#53", "#74", "#54"].join()) wrong.push(`最初の描画のイシューの一覧が違う: ${first.issues.join()}`);
      if (wide && !events.every((e) => first.zoom.some((t) => t.includes(e.text)))) wrong.push(`最初の描画の詳細に出来事がない: ${first.zoom.join(" / ")}`);
      if (c.query && first.zoomMarked !== "12") wrong.push(`最初の描画の詳細に、アドレスの出来事（#12）の印がない: ${first.zoomMarked}`);
      // 変化の通知が届いた後も同じ形のまま（den は埋め込んだリビジョンからの差分を送る）
      await page.waitForFunction(() => document.querySelector("#statusbar")?.textContent && !document.body.innerText.includes("読み込んでいます"), null, { timeout: 8000 }).catch(() => wrong.push("知らせの後に「読み込んでいます」が出た"));
    } else {
      if (!first.body.includes("人格を読み込んでいます")) wrong.push(`埋め込みのないページで読み込みの段を出していない: ${first.body}`);
      // 変化の通知が届いたら、今と同じく描く
      await page.waitForSelector("#bhead .bpn", { timeout: 10_000 }).catch(() => wrong.push("変化の知らせが届いても人格を描かない"));
      await page.waitForFunction(() => document.querySelectorAll(".worksec .wrow").length >= 6, null, { timeout: 10_000 }).catch(() => wrong.push("変化の知らせが届いてもイシューの一覧を描かない"));
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${OUT}/${c.name}-${c.width}.png`, animations: "disabled" });
    }
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${c.name} ${c.width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    await web.close();
  });
}

// ログを左右に払っている途中。den を開いて 140px 払ったまま撮る。本文がずれ、空いた側の端から移る先がのぞく。
// web-swipe-<明暗>-360 は左へ払い、右の端から次のオンラインの人格（🦊 調査担当）の名前がのぞく。
// web-swipe-home-<明暗>-360 は右へ払い、den は並びの最初のオンラインの人格なので、左の端から「⌂ ホーム」（家のアイコン）がのぞく（#663）
for (const home of [false, true]) for (const colorScheme of ["light", "dark"]) job(`web-swipe-${home ? "home-" : ""}${colorScheme}`, async (browser) => {
  const scene = { ...scenes.find((s) => s.name === "normal"), name: `web-swipe-${home ? "home-" : ""}${colorScheme}`, colorScheme };
  const web = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, colorScheme, hasTouch: true, isMobile: true });
  await context.addInitScript(colorHelper);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
  await page.waitForSelector("#flow .stream");
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  const cdp = await context.newCDPSession(page);
  const x = home ? 60 : 300, y = 500, dx = home ? 140 : -140;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 10, y }] });
  await page.waitForTimeout(150);
  const wrong = [];
  const at = await page.evaluate(() => {
    const peek = document.getElementById("swipePeek");
    const r = peek && !peek.hidden ? peek.getBoundingClientRect() : null;
    return { t: document.getElementById("tabpanel").style.transform, text: peek && !peek.hidden ? peek.textContent : null, icon: !!peek?.querySelector(".swic:not([hidden]) svg"), left: r && r.left, right: r && r.right, size: peek && getComputedStyle(peek).fontSize };
  });
  if (at.t !== `translateX(${dx}px)`) wrong.push(`本文が指についてずれない: ${at.t}`);
  const want = home ? "ホーム" : "🦊 調査担当";
  if (at.text !== want) wrong.push(`${home ? "「⌂ ホーム」" : "次の人格の名前"}がのぞかない: ${at.text}`);
  else {
    if (home ? Math.abs(at.right - (dx - 16)) >= 1 : Math.abs(at.left - (360 + dx + 16)) >= 1) wrong.push(`名前が本文の端の外側（16px）にない: ${at.left}〜${at.right}`);
    if (at.size !== "15px") wrong.push(`名前の字が 15px でない: ${at.size}`);
    if (at.icon !== home) wrong.push(home ? "ホームの家のアイコンがのぞかない" : "人格の名前に家のアイコンが付いている");
  }
  await page.screenshot({ path: `${OUT}/${scene.name}-360.png`, animations: "disabled" });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} 360px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  await web.close();
});

/**
 * ログの一番下が、フッターの上に見えているか。流れを一番下まで送ってから測る。
 * 1 列では、流れの箱は画面の下端まで、最後の行の下端はフッターのタブのバーの上端より上。ペインを並べる幅では、流れの箱はステータスバーの上端まで。
 */
async function bottomChecks(page, what) {
  await page.waitForTimeout(150);
  const at = await page.evaluate(() => {
    const flow = document.getElementById("flow");
    const last = flow.querySelector(".stream > li:last-child");
    // 列を並べる幅（den-cols）では、ログの列の下にフッターのタブのバーを出さず、ステータスバーを置く
    const bar = document.querySelector("#statusbar .tablist");
    const line = document.querySelector("#statusbar .sline");
    return { flow: flow.getBoundingClientRect().bottom, height: line ? document.getElementById("statusbar").getBoundingClientRect().top : innerHeight, last: last.getBoundingClientRect().bottom, bar: bar ? bar.getBoundingClientRect().top : innerHeight, rest: flow.scrollHeight - flow.clientHeight - flow.scrollTop };
  });
  const wrong = [];
  if (Math.abs(at.flow - at.height) >= 1) wrong.push(`${what}: 流れの下端が画面の下端（ステータスバーの上端）と合わない（${at.flow} / ${at.height}）`);
  if (at.rest >= 2) wrong.push(`${what}: 一番下に付いていない（残り ${at.rest}px）`);
  if (at.last > at.bar) wrong.push(`${what}: 最後の行がフッターに隠れる（行の下端 ${at.last}、フッターの上端 ${at.bar}）`);
  return wrong;
}

/**
 * イシューの詳細の本文（get_issue）。本文を読み終えるのを待って、見出し（作者・更新の時刻・状態）と本文を確かめる。違う点を返す。
 * bodies は場面の本文（番号 → GitHub が描いた HTML。false は GitHub で引けない）。本文は左右 20px の余白で、行間は字の 1.8 倍以上、段落の間をあける。
 * 本文は GitHub の HTML のまま差し込み（字は場面の本文と同じ）、リンクは https を新しいタブで開き、画像を包むリンクはない。チェックボックスの項目に点を付けず、表とコードはコンソールの色で囲む。
 * 引けない issue は、本文のフィールドに「本文を読めませんでした。」だけ（GitHub で開くリンクは見出しのもの）。PR は本文を読まない。
 */
async function issueBodyChecks(page, payloads, what) {
  const bodies = payloads.bodies ?? {};
  const issues = new Set((payloads.work?.issues ?? []).map((i) => i.number));
  const wrong = [];
  await page.waitForFunction(() => !document.querySelector("#issueScroll .iload")).catch(() => wrong.push(`${what}: 本文を読み終えない`));
  const s = await page.evaluate((bodies) => {
    const root = document.getElementById("issueScroll");
    const body = root?.querySelector(".ibody");
    const p = body?.querySelector("p");
    const cs = body && getComputedStyle(body);
    const z = document.documentElement.currentCSSZoom || 1;
    const paras = [...(body?.querySelectorAll(":scope > p") ?? [])];
    const n = Number(root?.querySelector(".ittl .wn")?.textContent.slice(1));
    // 場面の本文の字（画像のない本文だけ。画像は読み込めないと字に替わる）
    const source = typeof bodies[n] === "string" && !bodies[n].includes("<img") ? bodies[n] : null;
    const t = document.createElement("template");
    if (source) t.innerHTML = source;
    const bg = (el) => (el ? getComputedStyle(el).backgroundColor : null);
    return {
      n,
      meta: root?.querySelector(".imeta")?.textContent ?? null,
      head: !!root?.querySelector(".ihd > a.ilink[href^='https://github.com/']"),
      kind: !body ? null : body.classList.contains("ifail") ? "failed" : body.classList.contains("md") ? "md" : "empty",
      text: body?.textContent.replace(/\s+/g, " ").trim() ?? null,
      want: source ? t.content.textContent.replace(/\s+/g, " ").trim() : null,
      links: [...(body?.querySelectorAll("a[href]") ?? [])].map((a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel })),
      wrapped: body ? body.querySelectorAll("a img").length : 0,
      pad: cs ? [cs.paddingLeft, cs.paddingRight] : null,
      lead: p ? parseFloat(getComputedStyle(p).lineHeight) / parseFloat(getComputedStyle(p).fontSize) : null,
      gap: paras.length > 1 ? (paras[1].getBoundingClientRect().top - paras[0].getBoundingClientRect().bottom) / z : null,
      html: body ? body.querySelectorAll("script, iframe").length : 0,
      // GitHub の画面でだけ使う部品（見出しのリンクのアイコン、コードのコピーのボタン、隠した要素）
      chrome: body ? body.querySelectorAll("a.anchor, clipboard-copy, .zeroclipboard-container, .d-none").length : 0,
      tasks: [...(body?.querySelectorAll(".task-list-item") ?? [])].map((li) => getComputedStyle(li).listStyleType),
      pre: [...(body?.querySelectorAll("pre") ?? [])].map((el) => ({ bg: bg(el), font: getComputedStyle(el).fontFamily, fit: el.getBoundingClientRect().right <= body.getBoundingClientRect().right + 0.5 })),
      th: [...(body?.querySelectorAll("th") ?? [])].map((el) => ({ bg: bg(el), border: getComputedStyle(el).borderTopWidth })),
    };
  }, bodies);
  const want = issues.has(s.n) ? bodies[s.n] ?? "" : undefined;
  if (want === undefined) {
    if (s.kind !== null) wrong.push(`${what}: 本文のない行（PR）で本文の段を出す: ${JSON.stringify(s)}`);
    return wrong;
  }
  // 作者は読んだ本文（get_issue）から。読めなければ一覧に作者がない issue は出さない
  if (!s.meta || !/開いている|閉じた/.test(s.meta) || (want !== false && !s.meta.startsWith("example-bot · "))) wrong.push(`${what}: 見出しに作者・状態がない: ${s.meta}`);
  if (want === false) {
    // 本文のフィールドは「本文を読めませんでした。」だけ。GitHub で開くリンクは見出しのもの
    if (s.kind !== "failed" || s.text !== "本文を読めませんでした。" || s.links.length || !s.head) wrong.push(`${what}: 読めないときに、その旨だけと見出しの GitHub で開くリンクを出さない: ${JSON.stringify(s)}`);
    return wrong;
  }
  if (!want) {
    if (s.kind !== "empty" || s.text !== "本文はありません") wrong.push(`${what}: 本文がないときの形が違う: ${JSON.stringify(s)}`);
    return wrong;
  }
  if (s.kind !== "md") wrong.push(`${what}: 本文を描いていない: ${JSON.stringify(s)}`);
  if (s.pad?.join() !== "20px,20px") wrong.push(`${what}: 本文の左右の余白が 20px でない: ${s.pad}`);
  if (s.lead === null || s.lead < 1.8) wrong.push(`${what}: 本文の行間が字の 1.8 倍に届かない: ${s.lead}`);
  if (s.gap !== null && s.gap < 10) wrong.push(`${what}: 段落の間が詰まっている: ${s.gap}`);
  if (s.html) wrong.push(`${what}: 本文にスクリプトか iframe がある`);
  if (s.chrome) wrong.push(`${what}: 見出しのリンクの印かコードのコピーのボタンが残っている`);
  if (s.want !== null && s.text !== s.want) wrong.push(`${what}: 本文の字が場面の本文と違う: ${s.text}`);
  if (!s.links.every((l) => (l.href.startsWith("#") && !l.target) || (/^https:\/\//.test(l.href) && l.target === "_blank" && l.rel === "noopener"))) wrong.push(`${what}: 本文のリンクが https を新しいタブで開く形（本文の中のマークは # のまま）でない: ${JSON.stringify(s.links)}`);
  if (s.wrapped) wrong.push(`${what}: 画像を包むリンクが残っている`);
  if (s.tasks.some((t) => t !== "none")) wrong.push(`${what}: チェックボックスの項目に点が付く: ${s.tasks}`);
  if (s.pre.some((x) => x.bg === "rgba(0, 0, 0, 0)" || !/mono/i.test(x.font) || !x.fit)) wrong.push(`${what}: コードが盤の地の色・等幅の字で、本文の幅に収まっていない: ${JSON.stringify(s.pre)}`);
  if (s.th.some((x) => x.bg === "rgba(0, 0, 0, 0)" || !(parseFloat(x.border) > 0)))wrong.push(`${what}: 表の見出しの地か枠がない: ${JSON.stringify(s.th)}`);
  return wrong;
}

/**
 * 1 列（閉じた折りたたみ端末）の下のタブ（「ログ」「イシュー」）。ログを少し上へ戻してから行を押すと、その場で詳細に替えて開き（バーの左端は「‹」）、「‹」で戻ると元の位置のまま。
 * イシューの行を押すと、その場でイシューの詳細に替える。詳細（-detail）、イシュー（-issues）、イシューの詳細（-issue）、ドロワー（-drawer）を撮って、ログに戻す。違う点を返す。
 */
async function foldTabChecks(page, scene) {
  const wrong = [];
  await page.$eval("#flow", (el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 240; });
  await page.waitForTimeout(300);
  const top = await page.$eval("#flow", (el) => el.scrollTop);
  const seq = await page.evaluate(() => {
    const flow = document.getElementById("flow").getBoundingClientRect();
    const rows = [...document.querySelectorAll("#flow [data-zoom]")].filter((b) => { const r = b.getBoundingClientRect(); return r.top > flow.top + 200 && r.bottom < flow.bottom - 100; });
    return rows.length ? rows.at(-1).dataset.zoom : null;
  });
  if (!seq) return ["押せるログの行がない"];
  // 下のタブは「ログ」「イシュー」の 2 つ。バーの左端は「☰」、右端は絞り込み
  const tabs = await page.evaluate(() => ({ tabs: [...document.querySelectorAll("#statusbar .tablist [data-tab]")].map((b) => b.dataset.tab).join(), first: document.querySelector("#bhead .bleft")?.firstElementChild?.id ?? null, right: !!document.querySelector("#bhead .bright #feedPick") }));
  if (tabs.tabs !== "log,issues" || tabs.first !== "drawerBtn" || !tabs.right) wrong.push(`1 列のログ: 下のタブが「ログ」「イシュー」でないか、帯の左端が「☰」・右端が絞り込みでない: ${JSON.stringify(tabs)}`);
  await page.click(`#flow [data-zoom="${seq}"]`);
  await page.waitForSelector(`#zoomScroll .zi.sel[data-seq="${seq}"]`).catch(() => wrong.push("ログの行を押しても、その場で詳細に替えて押した項目を開かない"));
  await page.waitForTimeout(300);
  // 詳細は、その場でログと入れ替わる。バーの左端は「‹」（44px）、下のタブは「ログ」を選んだまま
  const d = await page.evaluate(() => {
    const back = document.getElementById("backBtn")?.getBoundingClientRect();
    const z = document.documentElement.currentCSSZoom || 1;
    return { tab: document.querySelector("#tab-log")?.getAttribute("aria-selected"), flow: !!document.getElementById("flow"), view: new URLSearchParams(location.search).get("view"), back: back ? [Math.round(back.width / z), Math.round(back.height / z)].join("x") : null, first: document.querySelector("#bhead .bleft")?.firstElementChild?.id ?? null };
  });
  if (d.tab !== "true" || d.flow || d.view !== "detail") wrong.push(`ログの行を押しても、その場で詳細に替わらない: ${JSON.stringify(d)}`);
  if (d.first !== "backBtn" || d.back !== "44x44") wrong.push(`詳細で、帯の左端が 44px の「‹」でない: ${JSON.stringify(d)}`);
  await shoot(page, scene, "detail");
  // 「‹」で一覧に戻ると、元の位置のまま
  await page.click("#backBtn");
  await page.waitForSelector("#flow .stream > li");
  await page.waitForTimeout(300);
  const back = await page.$eval("#flow", (el) => el.scrollTop);
  if (Math.abs(back - top) > 2) wrong.push(`「‹」でログに戻ると元の位置でない: ${top} → ${back}`);
  await page.click("#tab-issues");
  await page.waitForSelector("#wpane .worksec");
  await page.waitForTimeout(300);
  // イシューではバーの右端がマージ権。行の右端の ↗ は GitHub へのリンクで、行を押すとその場でイシューの詳細に替わる
  const iss = await page.evaluate(() => ({ merge: !!document.querySelector("#bhead .bright #mergePick"), row: document.querySelector("#wpane .wrow [data-issue]")?.dataset.issue ?? null, ext: !!document.querySelector("#wpane .wrow > a.ext[href^='https://github.com/']") }));
  if (!iss.merge) wrong.push("1 列のイシュー: 帯の右端がマージ権でない");
  if (!iss.row || !iss.ext) wrong.push(`1 列のイシュー: 行がイシューの詳細を開くボタンと、右端の ↗ のリンクでない: ${JSON.stringify(iss)}`);
  await shoot(page, scene, "issues");
  if (iss.row) {
    // PR の行（閉じた PR も）なら、最初のリンクは「本文 ↗」（#541）。一覧が替わる前に見る
    const pr = await page.evaluate((n) => !!document.querySelector(`#wpane .wrow.pr [data-issue="${n}"]`), iss.row);
    await page.click(`#wpane [data-issue="${iss.row}"]`);
    await page.waitForSelector("#issueScroll .ihd").catch(() => wrong.push("イシューの行を押しても、その場でイシューの詳細に替わらない"));
    await page.waitForTimeout(300);
    const id = await page.evaluate(() => ({ title: document.querySelector("#issueScroll .ittl")?.textContent ?? null, link: document.querySelector("#issueScroll .ilink")?.textContent.trim() ?? null, first: document.querySelector("#bhead .bleft")?.firstElementChild?.id ?? null, tab: document.querySelector("#tab-issues")?.getAttribute("aria-selected"), view: new URLSearchParams(location.search).get("view"), issue: new URLSearchParams(location.search).get("issue") }));
    if (!id.title?.startsWith(`#${iss.row} `) || id.link !== (pr ? "本文" : "GitHub で開く") || id.first !== "backBtn" || id.tab !== "true" || id.view !== "issue" || id.issue !== iss.row) wrong.push(`イシューの詳細が違う: ${JSON.stringify(id)}`);
    wrong.push(...(await issueBodyChecks(page, scene.payloads, "1 列のイシューの詳細")));
    await page.click("#backBtn");
    await page.waitForSelector("#wpane .worksec");
    await page.waitForTimeout(300);
    // 本文のある issue（-issue）。段落・リスト・行内のコードの本文を見本（Col1e）と見比べる
    await page.$eval('#wpane [data-issue="90"]', (el) => el.click());
    await page.waitForFunction(() => document.querySelector("#issueScroll .ittl .wn")?.textContent === "#90");
    wrong.push(...(await issueBodyChecks(page, scene.payloads, "1 列の本文のあるイシューの詳細")));
    await shoot(page, scene, "issue");
    await page.click("#backBtn");
    await page.waitForSelector("#wpane .worksec");
    await page.waitForTimeout(300);
    // 本文を GitHub で引けない issue（-issue-failed）
    const failed = Object.keys(scene.payloads.bodies).find((n) => scene.payloads.bodies[n] === false);
    await page.$eval(`#wpane [data-issue="${failed}"]`, (el) => el.click());
    await page.waitForSelector("#issueScroll .ihd");
    wrong.push(...(await issueBodyChecks(page, scene.payloads, "1 列の読めない本文")));
    await shoot(page, scene, "issue-failed");
    await page.click("#backBtn");
    await page.waitForSelector("#wpane .worksec");
    await page.waitForTimeout(300);
  }
  wrong.push(...(await openDrawer(page)));
  await page.waitForTimeout(300);
  await shoot(page, scene, "drawer");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".drawer:not(.open)", { state: "attached" });
  await page.click("#tab-log");
  await page.waitForSelector("#flow .stream > li");
  await page.waitForTimeout(300);
  return wrong;
}

// 折りたたみ端末（Pixel 10 Fold。倍率 2.438）。開いた状態（883×852）で撮り、閉じた（444×970）・向きを変えた・高さが変わったときも、ログの一番下がフッターの上に見えるかを確かめる。
// 撮るのは明暗それぞれの、開いた状態（web-fold-<明暗>-883。ログと詳細の 2 列）と「イシュー」に替えた 2 列（-883-issues）とドロワー（-883-drawer）、
// 閉じた状態（-444）とその詳細（-444-detail）・イシュー（-444-issues）・イシューの詳細（-444-issue）・ドロワー（-444-drawer）、開いた状態の向きを変えた形（-852。2 列のまま）
{
  const base = scenes.find((s) => s.name === "feed-long");
  for (const colorScheme of ["light", "dark"]) job(`web-fold-${colorScheme}`, async (browser) => {
    // issue と PR はペインを並べる形の場面のもの（イシューとイシューの詳細を撮る）
    const scene = { ...base, name: `web-fold-${colorScheme}`, colorScheme, payloads: { ...base.payloads, work: wideScenes[0].payloads.work, bodies: wideScenes[0].payloads.bodies } };
    const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
    const context = await browser.newContext({ viewport: { width: 883, height: 852 }, screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438, colorScheme, hasTouch: true });
    // den が配るコンソールの JS は先頭でバージョンを入れる（ドロワーのバージョンの表とリロードのアイコンが出る）
    await context.addInitScript(() => { window.DEN_BUILD = { commit: "41c65f0" }; });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
    await page.waitForSelector("#flow .stream > li");
    await page.evaluate(() => document.fonts.ready);
    const wrong = await bottomChecks(page, "開いた（883×852）");
    // 画面の長い辺が 1200px に届かないので、コンソールは 1 倍で描く
    const z = await page.evaluate(() => ({ large: document.documentElement.classList.contains("den-large"), zoom: document.documentElement.currentCSSZoom || 1 }));
    if (z.large || z.zoom !== 1) wrong.push(`画面 883×852 で、盤が 1 倍で描かれていない: ${JSON.stringify(z)}`);
    // ステータスバーの色は、地の色（--bg）に合わせる
    const color = await page.evaluate(() => {
      const meta = [...document.querySelectorAll('meta[name="theme-color"]')].find((m) => matchMedia(m.media).matches);
      const bg = getComputedStyle(document.body).backgroundColor;
      const hex = "#" + bg.match(/\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
      return { meta: meta?.content, bg: hex };
    });
    if (color.meta !== color.bg) wrong.push(`theme-color（${color.meta}）が地の色（${color.bg}）と違う`);
    await shoot(page, scene);
    // 開いた状態はログと詳細の 2 列（ドロワーは並べず、☰ で重ねて出す）。バーの「イシュー」に替えたイシューとイシューの詳細の 2 列と、左のドロワーを開いた形も撮る
    {
      const two = await page.evaluate(() => ({ cols: document.querySelectorAll("#view .wcols > .wc").length, dock: document.documentElement.classList.contains("den-dock") }));
      if (two.cols !== 2 || two.dock) wrong.push(`開いた状態で、ドロワーを並べずにログと詳細の 2 列にしていない: ${JSON.stringify(two)}`);
      await page.click("#tab-issues");
      await page.waitForSelector("#wcol .worksec");
      await page.waitForTimeout(400);
      const pair = await page.evaluate(() => [...document.querySelectorAll("#view .wcols > .wc")].map((c) => (c.classList.contains("wcolsec") ? "issues" : c.classList.contains("icol") ? "issue" : "?")).join());
      if (pair !== "issues,issue") wrong.push(`開いた状態の「イシュー」が、イシューとイシューの詳細の 2 列でない: ${pair}`);
      wrong.push(...(await issueBodyChecks(page, scene.payloads, "2 列のイシューの詳細")));
      await shoot(page, scene, "issues");
      // 見出し・チェックボックス・コード・引用・表のある本文（-883-issue）
      await page.$eval(`#wcol [data-issue="${wideScenes[0].wide.pick}"]`, (el) => el.click());
      await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, wideScenes[0].wide.pick);
      wrong.push(...(await issueBodyChecks(page, scene.payloads, "2 列の差し替えたイシューの詳細")));
      await shoot(page, scene, "issue");
      // 本文を下まで読んだ後に別の issue を押すと、一番上から出す（前の issue を読んだ位置を残さない）
      await page.$eval("#issueScroll", (el) => { const pad = document.createElement("div"); pad.id = "scrollPad"; pad.style.height = "3000px"; el.append(pad); el.scrollTop = 1200; });
      const scrolled = await page.$eval("#issueScroll", (el) => el.scrollTop);
      await page.$eval(`#wcol [data-issue="${wideScenes[0].wide.first}"]`, (el) => el.click());
      await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, wideScenes[0].wide.first);
      const top = await page.$eval("#issueScroll", (el) => ({ top: el.scrollTop, pad: !!el.querySelector("#scrollPad") }));
      if (scrolled < 1000 || top.top !== 0 || top.pad) wrong.push(`別の issue を押しても、本文の欄が一番上から出ない: ${scrolled} → ${JSON.stringify(top)}`);
      await page.click("#tab-log");
      await page.waitForSelector("#flow .stream > li");
      wrong.push(...(await openDrawer(page)));
      await page.waitForTimeout(300);
      await shoot(page, scene, "drawer");
      // 外を押すと閉じる
      await page.mouse.click(860, 400);
      await page.waitForSelector(".drawer:not(.open)", { state: "attached" });
    }
    // n は期待する列の数
    for (const [what, size, n] of [
      ["閉じた（444×970）", { width: 444, height: 970 }, 1],
      ["開き直した（883×852）", { width: 883, height: 852 }, 2],
      // 向きを変えても 2 列のまま
      ["向きを変えた（852×883）", { width: 852, height: 883 }, 2],
      ["向きを戻した（883×852）", { width: 883, height: 852 }, 2],
      ["高さが縮んだ（883×600）", { width: 883, height: 600 }, 2],
      ["高さが戻った（883×852）", { width: 883, height: 852 }, 2],
      // 2 列のまま幅だけが広がる
      ["幅だけが広がった（1000×852）", { width: 1000, height: 852 }, 2],
      ["幅だけが戻った（883×852）", { width: 883, height: 852 }, 2],
      // ドロワーを並べて 2 列に広がって、戻る
      ["ドロワーを並べた（1400×852）", { width: 1400, height: 852 }, 2],
      ["2 列に戻った（883×852）", { width: 883, height: 852 }, 2],
    ]) {
      await page.setViewportSize(size);
      wrong.push(...(await bottomChecks(page, what)));
      const cols = await page.evaluate(() => document.querySelectorAll("#view .wcols > .wc").length || 1);
      if (cols !== n) wrong.push(`${what}: ${n} 列でない（${cols} 列）`);
      if (what.startsWith("向きを変えた")) await shoot(page, scene);
      // 閉じた状態は、下のタブで 1 つずつ見せる。行を押すとその場で詳細かイシューの詳細に替えて開き、「‹」で戻ると元の位置のまま。ドロワーも撮る
      if (what.startsWith("閉じた")) {
        await shoot(page, scene);
        wrong.push(...(await foldTabChecks(page, scene)));
      }
    }
    // window の resize なしに流れの箱だけが低くなっても（resize の後で箱が変わる端末）、一番下に付け直す
    await page.evaluate(() => { document.querySelector(".layout").style.height = "calc(100% - 120px)"; });
    await page.waitForTimeout(150);
    const rest = await page.evaluate(() => { const f = document.getElementById("flow"); return f.scrollHeight - f.clientHeight - f.scrollTop; });
    if (rest >= 2) wrong.push(`箱だけが低くなったとき、一番下に付いていない（残り ${rest}px）`);
    await page.evaluate(() => { document.querySelector(".layout").style.height = ""; });
    const bad = await overflow(page);
    // ホーム画面のアプリは引き下げて読み直せないので、ドロワーのリロードのアイコンで読み直す（コンソールのページを den から取り直す）
    const pagesBefore = web.control.pages;
    wrong.push(...(await openDrawer(page)));
    await page.waitForTimeout(300);
    await Promise.all([page.waitForNavigation(), page.click("#reloadPanel")]);
    await page.waitForSelector("#flow .stream > li");
    if (web.control.pages !== pagesBefore + 1) wrong.push(`リロードのアイコンで盤のページを読み直さない（${pagesBefore} → ${web.control.pages}）`);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name}${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    await web.close();
  });
}

/**
 * issue の本文の画像の置き場（GitHub の添付とバッジ、非公開のリポジトリの添付、camo）を、撮影の画像に差し替える。名前に -wide（1600×800）・-small（320×200）・badge（ci.yml。90×20）の付く URL は画像、
 * camo は元の URL が sample.png なら画像（480×240）。-clip.webm の付く URL は、clip を渡していれば動画（webm）。ほかの URL（消えた動画の添付も）は 404。
 * 絵文字の画像（github.githubassets.com の /images/icons/emoji/）は丸い画像。GitHub でない置き場（example.com）にはつながない。
 * 返す関数に true を渡すと、それからは非公開のリポジトリの添付を 404 にする（URL の期限が切れた形）。毎回読み直すよう、画像は持たせない（no-store）。
 */
async function routeAttachments(context, clip = null) {
  let expired = false;
  const answer = (route, path) => {
    if (clip && path.endsWith("-clip.webm")) return route.fulfill({ status: 200, contentType: "video/webm", headers: { "cache-control": "no-store" }, body: clip });
    const kind = path.endsWith("-wide") || path.endsWith("-wide.png") ? "wide" : path.endsWith("-small") ? "small" : path.endsWith("/ci.yml/badge.svg") ? "badge" : null;
    if (!kind) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "cache-control": "no-store" }, body: shapes[kind] });
  };
  const svg = (w, h, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
  const shapes = {
    wide: svg(1600, 800, `<rect width="1600" height="800" fill="#dfe6ee"/><rect x="60" y="60" width="1480" height="96" rx="16" fill="#ffffff"/><rect x="1300" y="84" width="200" height="48" rx="24" fill="#3b6fd8"/><rect x="60" y="200" width="700" height="540" rx="16" fill="#ffffff"/><rect x="820" y="200" width="720" height="540" rx="16" fill="#ffffff"/><circle cx="800" cy="400" r="120" fill="#e8a33d" fill-opacity=".8"/>`),
    small: svg(320, 200, `<rect width="320" height="200" rx="12" fill="#2f3a48"/><rect x="24" y="24" width="160" height="20" rx="6" fill="#cfd8e3"/><rect x="24" y="60" width="272" height="72" rx="8" fill="#43506a"/><rect x="200" y="150" width="96" height="30" rx="15" fill="#3b6fd8"/>`),
    camo: svg(480, 240, `<rect width="480" height="240" rx="10" fill="#e9e2d4"/><rect x="24" y="24" width="200" height="24" rx="6" fill="#b85434"/><rect x="24" y="72" width="432" height="140" rx="8" fill="#ffffff"/>`),
    badge: svg(90, 20,`<rect width="90" height="20" rx="3" fill="#555"/><rect x="44" width="46" height="20" rx="3" fill="#3fb950"/><text x="8" y="14" font-size="11" fill="#fff" font-family="sans-serif">build</text><text x="50" y="14" font-size="11" fill="#fff" font-family="sans-serif">pass</text>`),
  };
  await context.route("https://github.com/**", (route) => answer(route, new URL(route.request().url()).pathname));
  await context.route("https://private-user-images.githubusercontent.com/**", (route) => (expired ? route.fulfill({ status: 404, body: "" }) : answer(route, new URL(route.request().url()).pathname)));
  // camo（外の画像の中継）。元の URL（16 進）が sample.png なら画像、ほかは 404
  await context.route("https://camo.githubusercontent.com/**", (route) => {
    const hex = new URL(route.request().url()).pathname.split("/").pop();
    if (!Buffer.from(hex, "hex").toString().endsWith("/sample.png")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "cache-control": "no-store" }, body: shapes.camo });
  });
  await context.route("https://github.githubassets.com/images/icons/emoji/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg(64, 64, `<circle cx="32" cy="32" r="30" fill="#8b6a3e"/><circle cx="22" cy="26" r="5" fill="#fff"/><circle cx="42" cy="26" r="5" fill="#fff"/><path d="M18 42 q14 12 28 0" stroke="#fff" stroke-width="4" fill="none"/>`) }));
  await context.route("https://example.com/**", (route) => route.abort());
  return (value) => { expired = value; };
}

/** 撮影の動画（webm。320×180 の 0.6 秒ほど）を、ブラウザの MediaRecorder で作る。 */
async function webmClip(browser) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const b64 = await p.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 180;
    const g = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => { rec.onstop = r; });
    rec.start();
    for (let i = 0; i < 15; i++) {
      g.fillStyle = "#dfe6ee";
      g.fillRect(0, 0, 320, 180);
      g.fillStyle = "#3b6fd8";
      g.fillRect(20 + i * 12, 70, 80, 40);
      await new Promise((r) => setTimeout(r, 40));
    }
    rec.stop();
    await done;
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = "";
    for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s);
  });
  await ctx.close();
  return Buffer.from(b64, "base64");
}

/**
 * 見出しへのリンク・絵文字・相対のリンク・図の埋め込み・動画のある本文（#74）。違う点を返す。
 * 絵文字の画像は字の大きさで出て、相対のリンクは issue の URL を起点に解いて新しいタブで開き、図の埋め込みは元のコードの pre だけ（回るマークと空きはない）。
 * 非公開のリポジトリの添付の動画を出し、見出しへのリンクを押すと、アドレスを変えずにその見出しを見せる。
 */
async function richChecks(page, what) {
  const wrong = [];
  await page.waitForFunction(() => {
    const body = document.querySelector("#issueScroll .ibody");
    const img = body?.querySelector("img.emoji");
    const v = body?.querySelector("video");
    return img?.complete && img.naturalWidth > 0 && v && v.readyState >= 2;
  }, null, { timeout: 8000 }).catch(() => wrong.push(`${what}: 絵文字の画像か動画を読み終えない`));
  const s = await page.evaluate(() => {
    const body = document.querySelector("#issueScroll .ibody");
    const img = body.querySelector("img.emoji");
    const p = img?.closest("p");
    return {
      emoji: img ? { h: img.getBoundingClientRect().height, font: parseFloat(getComputedStyle(p).fontSize) } : null,
      links: [...body.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.target]),
      pre: [...body.querySelectorAll("pre")].map((el) => el.textContent),
      enrich: body.querySelectorAll("section, .js-render-enrichment-loader, svg.octospinner, .render-plaintext-hidden").length,
      alts: [...body.querySelectorAll(".mdalt")].map((el) => el.textContent),
      ids: [...body.querySelectorAll("h2")].map((h) => h.id),
    };
  });
  if (!s.emoji || s.emoji.h < s.emoji.font || s.emoji.h > s.emoji.font * 1.5) wrong.push(`${what}: 絵文字の画像が字の大きさで出ていない: ${JSON.stringify(s.emoji)}`);
  const want = [["#やること", ""], ["https://github.com/example/den/issues/docs/spec/README.md", "_blank"], ["https://github.com/example/den/issues/53", "_blank"]];
  if (JSON.stringify(s.links) !== JSON.stringify(want)) wrong.push(`${what}: 相対のリンクを issue の URL を起点に解いていない: ${JSON.stringify(s.links)}`);
  if (s.pre.join() !== "graph LR\n  repos.json --> 表示名\n" || s.enrich) wrong.push(`${what}: 図の埋め込みを元のコードだけにしていない: ${JSON.stringify(s)}`);
  if (s.alts.length) wrong.push(`${what}: 字に戻した画像か動画がある: ${s.alts}`);
  if (s.ids.join() !== "user-content-流れ,user-content-やること") wrong.push(`${what}: 見出しに行き先の id がない: ${s.ids}`);
  // 見出しへのリンクを押すと、アドレスを変えずに、下の見出し「やること」を見せる
  const url = page.url();
  const seen = () => page.$eval("#issueScroll", (root) => {
    const h = [...root.querySelectorAll(".ibody h2")].at(-1).getBoundingClientRect();
    const r = root.getBoundingClientRect();
    return h.top >= r.top && h.bottom <= r.bottom;
  });
  await page.$eval("#issueScroll", (root) => root.scrollTo(0, 0));
  await page.waitForTimeout(100);
  if (await seen()) wrong.push(`${what}: 見出し「やること」が、初めから見えている（スクロールを確かめられない）`);
  await page.click('#issueScroll .ibody a[href="#やること"]');
  await page.waitForTimeout(400);
  if (!(await seen()) || page.url() !== url) wrong.push(`${what}: 見出しへのリンクで、アドレスを変えずに見出しを見せない`);
  await page.$eval("#issueScroll", (root) => root.scrollTo(0, 0));
  return wrong;
}

/**
 * 非公開のリポジトリの添付の動画の URL の期限。読んでから 4 分を過ぎて動画が読み込めなくなると（止めておいた動画を、期限を過ぎてから再生した形）、
 * 画像と同じく本文を 1 回読み直して作り直し、動画は読み直した本文の URL で出る。違う点を返す。
 * 期限のない画像（絵文字と camo）だけの本文（#54）は、4 分を過ぎて出し直しても読み直さず、4 分を過ぎて画像が読めなくなっても読み直さずにすぐ字に戻す。
 */
async function videoExpiryChecks(page, calls, list, what) {
  const wrong = [];
  const open = async (n) => {
    await page.$eval(`${list} [data-issue="${n}"]`, (el) => el.click());
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, n);
    await page.waitForFunction(() => !document.querySelector("#issueScroll .iload"));
  };
  // 期限のない画像（絵文字と camo）だけの本文は、期限で読み直さない。4 分を過ぎて画像が読めなくなっても読み直さず、すぐ字に戻す
  const plain = () => calls.filter((n) => n === 54).length;
  await open(54);
  await page.waitForFunction(() => [...document.querySelectorAll("#issueScroll .ibody img")].filter((i) => i.complete && i.naturalWidth > 0).length === 2, null, { timeout: 8000 })
    .catch(() => wrong.push(`${what}: 期限のない画像を読み込まない`));
  const once = plain();
  await page.clock.fastForward("05:00");
  await open(53);
  await open(54);
  await page.waitForTimeout(500);
  if (plain() !== once) wrong.push(`${what}: 期限のない画像だけの本文を、4 分を過ぎて出し直すと読み直す`);
  await page.clock.fastForward("05:00");
  await page.$eval("#issueScroll .ibody img:not(.emoji)", (img) => { img.src = img.src.replace(/[0-9a-f]+$/, "00"); });
  await page.waitForFunction(() => document.querySelector("#issueScroll .ibody .mdalt")?.textContent === "画像: 外の置き場の画像", null, { timeout: 3000 })
    .catch(() => wrong.push(`${what}: 期限のない本文で読めない画像を、すぐ字に戻さない`));
  await page.waitForTimeout(500);
  if (plain() !== once) wrong.push(`${what}: 期限のない本文で画像が読めないと、get_issue を呼び直す（${plain() - once} 回）`);
  // 動画
  await open(74);
  await page.waitForFunction(() => document.querySelector("#issueScroll .ibody video")?.readyState >= 1, null, { timeout: 8000 })
    .catch(() => wrong.push(`${what}: 動画を読み込まない`));
  await page.$eval("#issueScroll .ibody video", (v) => { v.__mark = true; });
  const count = () => calls.filter((n) => n === 74).length;
  const before = count();
  await page.clock.fastForward("05:00");
  // 期限の切れた URL の形（読み込めない URL）にして、動画を読み込めなくする
  await page.$eval("#issueScroll .ibody video", (v) => { v.src = v.src.replace("-clip.webm", "-gone.webm"); });
  await page.waitForFunction(() => {
    const v = document.querySelector("#issueScroll .ibody video");
    return v && !v.__mark && v.readyState >= 1 && !v.error;
  }, null, { timeout: 8000 }).catch(() => wrong.push(`${what}: 読み込めない動画のために、本文を読み直して作り直さない`));
  await page.waitForTimeout(500);
  const alts = await page.$$eval("#issueScroll .ibody .mdalt", (els) => els.map((el) => el.textContent));
  if (alts.length) wrong.push(`${what}: 動画を字に戻した: ${alts}`);
  if (count() !== before + 1) wrong.push(`${what}: 動画の期限で、本文を 1 回だけ読み直していない（${count() - before} 回）`);
  return wrong;
}

/**
 * イシューの詳細の本文の画像。今出している issue の本文の画像を、読み終える（読めた・読めない）のを待って確かめる。違う点を返す。
 * ok なら、画像は 4 つとも（camo の外の画像も）出ていて、詳細の幅を超えず（幅の広い画像は幅いっぱい）、縦横の比を保ち、説明を alt に持ち、リンクの中になく（押せない）、字には戻っていない。
 * そうでなければ、画像と動画はすべて「画像: <説明>」「動画: <名前>」の字（リンクでない）に戻っている。
 */
async function imageChecks(page, what, ok) {
  const wrong = [];
  await page.waitForFunction(() => {
    const body = document.querySelector("#issueScroll .ibody");
    const imgs = [...(body?.querySelectorAll("img") ?? [])];
    return body && imgs.every((i) => i.complete && i.naturalWidth > 0) && !body.querySelector("video") && imgs.length + body.querySelectorAll(".mdalt").length === 4;
  }, null, { timeout: 8000 }).catch(() => wrong.push(`${what}: 画像を読み終えない`));
  const s = await page.evaluate(() => {
    const body = document.querySelector("#issueScroll .ibody");
    const inner = body.clientWidth - parseFloat(getComputedStyle(body).paddingLeft) - parseFloat(getComputedStyle(body).paddingRight);
    return {
      inner,
      imgs: [...body.querySelectorAll("img")].map((i) => {
        const r = i.getBoundingClientRect();
        return { alt: i.alt, inLink: !!i.closest("a"), cursor: getComputedStyle(i).cursor, w: r.width, h: r.height, ratio: i.naturalHeight ? i.naturalWidth / i.naturalHeight : null };
      }),
      alts: [...body.querySelectorAll(".mdalt")].map((el) => ({ text: el.textContent, inLink: !!el.closest("a") })),
    };
  });
  for (const i of s.imgs) {
    if (i.inLink || i.cursor === "pointer") wrong.push(`${what}: 画像が押せる形になっている: ${JSON.stringify(i)}`);
    if (i.w > s.inner + 0.5) wrong.push(`${what}: 画像が詳細の幅（${s.inner}px）を超える: ${JSON.stringify(i)}`);
    if (i.ratio && Math.abs(i.w / i.h - i.ratio) > 0.02) wrong.push(`${what}: 画像の縦横の比が崩れている: ${JSON.stringify(i)}`);
  }
  if (ok) {
    if (s.imgs.length !== 4 || s.alts.length) wrong.push(`${what}: 読める画像を 4 つとも出していない: ${JSON.stringify(s)}`);
    const [wide, small] = s.imgs;
    if (wide && Math.abs(wide.w - s.inner) > 0.5) wrong.push(`${what}: 幅の広い画像が詳細の幅いっぱいでない（${wide.w} / ${s.inner}）`);
    if (small && Math.round(small.w) !== 320) wrong.push(`${what}: 幅の付いた <img> がその幅でない: ${small.w}`);
    if (s.imgs.map((i) => i.alt).join() !== "右上のボタン（SupOpen1〜3）,ダイアログ（SupOpen4〜7）,外の置き場の画像,build") wrong.push(`${what}: 説明が alt にない: ${JSON.stringify(s.imgs.map((i) => i.alt))}`);
    // 画像を押しても何も開かない（画像を包んでいたリンクも開かない）
    const pages = page.context().pages().length;
    const url = page.url();
    for (const k of [0, 2, 3]) {
      await page.click(`#issueScroll .ibody img >> nth=${k}`);
      await page.waitForTimeout(300);
    }
    if (page.context().pages().length !== pages || page.url() !== url) wrong.push(`${what}: 画像を押すと何かが開く`);
  } else {
    const got = s.alts.map((a) => (a.inLink ? `リンク: ${a.text}` : a.text)).join();
    if (s.imgs.length || got !== "画像: 消えた見本,画像: 外の置き場の画像,画像: build,動画: demo.mp4") wrong.push(`${what}: 読み込めない画像と動画を、「画像: 説明」「動画: 名前」の字に戻していない: ${got}`);
  }
  return wrong;
}

/**
 * 非公開のリポジトリの添付画像の URL の期限（読んでから 5 分）。時計を進めて、読んでから 4 分を過ぎた本文を読み直すかを確かめる。違う点を返す。
 * - 出し続けている本文は、4 分を過ぎても読み直さない。
 * - 4 分を過ぎた本文を出し直すと（ほかの issue から戻ると）、get_issue を呼び直す。
 * - 4 分を過ぎた本文の画像が読み込めないと、1 回だけ読み直し、それでも読み込めなければ「画像: 説明」の字に戻す。
 * - 読めなかった直後（読み直せないとき）は、画像が読み込めなければ待たずに字に戻す。
 * - 読み直している間に画像が読み込めず、読み直しも失敗したら、その画像を字に戻す。
 * calls は get_issue で読んだ issue の番号の並び（撮影の den が足す）。expire は routeAttachments が返す関数。fail に true を渡すと、それからは get_issue が github_failed になる。
 */
async function imageExpiryChecks(page, calls, expire, fail, list, what) {
  const wrong = [];
  const open = async (n) => {
    await page.$eval(`${list} [data-issue="${n}"]`, (el) => el.click());
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, n);
    await page.waitForFunction(() => !document.querySelector("#issueScroll .iload"));
  };
  const count = () => calls.filter((n) => n === 90).length;
  await open(90);
  const first = count();
  await page.clock.fastForward("05:00");
  await page.waitForTimeout(300);
  if (count() !== first) wrong.push(`${what}: 出し続けている本文を、4 分を過ぎて読み直す`);
  // ほかの issue に替えて戻ると、読み直す
  await open(53);
  await open(90);
  await page.waitForTimeout(500);
  if (count() !== first + 1) wrong.push(`${what}: 4 分を過ぎた本文を出し直しても、読み直さない（${count() - first} 回）`);
  // 期限の切れた添付が読み込めないとき。4 分を過ぎてから画像を読み直す（後から読み込む画像の形）と、1 回だけ読み直してから字に戻す
  await page.clock.fastForward("05:00");
  expire(true);
  await page.$eval("#issueScroll .ibody img", (img) => { img.src = `${img.src}&again=1`; });
  await page.waitForFunction(() => document.querySelector("#issueScroll .ibody .mdalt")?.textContent === "画像: 右上のボタン（SupOpen1〜3）", null, { timeout: 8000 })
    .catch(() => wrong.push(`${what}: 期限の切れた添付を、字に戻さない`));
  await page.waitForTimeout(500);
  if (count() !== first + 2) wrong.push(`${what}: 期限の切れた添付で、1 回だけ読み直していない（${count() - first - 1} 回）`);
  // 読み直せないとき（読めなかった直後）は、画像が読み込めなければ待たずにすぐ字に戻す
  const alts = () => page.$$eval("#issueScroll .ibody .mdalt", (els) => els.map((el) => el.textContent).join());
  expire(false);
  fail(true);
  await open(53);
  await page.clock.fastForward("05:00");
  await open(90);
  // 読み直しが失敗し終えるのを待つ
  await page.waitForTimeout(1200);
  if (count() !== first + 3) wrong.push(`${what}: 4 分を過ぎた本文を出し直しても、読み直さない（読めないとき。${count() - first - 2} 回）`);
  expire(true);
  await page.$eval("#issueScroll .ibody img", (img) => { img.src = `${img.src}&again=2`; });
  await page.waitForFunction(() => document.querySelector("#issueScroll .ibody .mdalt")?.textContent === "画像: 右上のボタン（SupOpen1〜3）", null, { timeout: 3000 })
    .catch(() => wrong.push(`${what}: 読み直せないときに、読み込めない添付をすぐ字に戻さない`));
  await page.waitForTimeout(500);
  if (count() !== first + 3) wrong.push(`${what}: 読めなかった直後に、画像のために読み直す（${count() - first - 3} 回）`);
  // 出し直して読み直している間に添付が読み込めず、その読み直しも失敗したら、壊れた画像のままにせず字に戻す
  await open(53);
  await page.clock.fastForward("05:00");
  await open(90);
  await page.waitForFunction(() => document.querySelector("#issueScroll .ibody .mdalt")?.textContent === "画像: 右上のボタン（SupOpen1〜3）", null, { timeout: 8000 })
    .catch(() => wrong.push(`${what}: 読み直しが失敗したとき、読み込めない添付を字に戻さない`));
  await page.waitForTimeout(1200);
  if (count() !== first + 4)wrong.push(`${what}: 出し直しの読み直しが 1 回でない（${count() - first - 3} 回）`);
  if ((await alts()) !== "画像: 右上のボタン（SupOpen1〜3）") wrong.push(`${what}: 読み込める画像まで字に戻している: ${await alts()}`);
  fail(false);
  expire(false);
  return wrong;
}

// 本文の画像（web-image-<明暗>）。折りたたみ端末の閉じた 1 列（-444-issue-image・-444-issue-image-broken）と、開いた 2 列（-883-issue-image・-883-issue-image-broken）で、
// 読める画像のある本文（#90）と、読み込めない画像のある本文（#53）を撮る。見出しへのリンク・絵文字・相対のリンク・図の埋め込み・動画のある本文（#74）も
// -444-issue-rich・-883-issue-rich で撮る（richChecks）。2 列では、添付の URL の期限で本文を読み直すか（imageExpiryChecks）と、
// 動画の期限で本文を読み直すか、期限のない画像だけの本文を期限で読み直さないか（videoExpiryChecks）も確かめる
const RICH_SHOTS = [[90, true, "issue-image"], [53, false, "issue-image-broken"], [74, null, "issue-rich"]];
for (const colorScheme of ["light", "dark"]) job(`web-image-${colorScheme}`, async (browser) => {
  const base = scenes.find((s) => s.name === "feed-long");
  const scene = { ...base, name: `web-image-${colorScheme}`, colorScheme, payloads: { ...base.payloads, work: wideScenes[0].payloads.work, bodies: imageBodies } };
  const calls = [];
  let failing = false;
  const answer = sceneAnswer(scene.payloads);
  const web = await serveWeb({
    scope: scene.scope, css: ASSETS.css, js: ASSETS.js,
    answer: (tool, input) => {
      if (tool === "get_issue") {
        calls.push(input.issue);
        // 読めないときは少し待ってから答える（読み直している間に画像が読み込めない形を作る）
        if (failing) return new Promise((_, reject) => setTimeout(() => reject({ code: "github_failed", message: "GitHub で引けませんでした" }), 800));
      }
      return answer(tool, input);
    },
  });
  const context = await browser.newContext({ viewport: { width: 444, height: 970 }, screen: { width: 444, height: 970 }, deviceScaleFactor: 2.438, colorScheme, hasTouch: true });
  const expire = await routeAttachments(context, await webmClip(browser));
  await context.addInitScript(() => { window.DEN_BUILD = { commit: "41c65f0" }; });
  const page = await context.newPage();
  // 時計は進めるときだけ進める（ふだんはそのまま流れる）
  await page.clock.install();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  // 1 列。イシューのタブで行を押して、その場でイシューの詳細に替える
  await page.click("#tab-issues");
  await page.waitForSelector("#wpane .worksec");
  for (const [n, ok, suffix] of RICH_SHOTS) {
    await page.$eval(`#wpane [data-issue="${n}"]`, (el) => el.click());
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, n);
    wrong.push(...(await issueBodyChecks(page, scene.payloads, `1 列の #${n}`)));
    wrong.push(...(await (ok === null ? richChecks(page, `1 列の #${n}`) : imageChecks(page, `1 列の #${n}`, ok))));
    await shoot(page, scene, suffix);
    await page.click("#backBtn");
    await page.waitForSelector("#wpane .worksec");
    await page.waitForTimeout(300);
  }
  // 2 列。イシューとイシューの詳細を並べ、行を押して差し替える
  await page.setViewportSize({ width: 883, height: 852 });
  await page.waitForTimeout(300);
  if (!(await page.$("#wcol .worksec"))) await page.click("#tab-issues");
  await page.waitForSelector("#wcol .worksec");
  await page.waitForTimeout(300);
  for (const [n, ok, suffix] of RICH_SHOTS) {
    await page.$eval(`#wcol [data-issue="${n}"]`, (el) => el.click());
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl .wn")?.textContent === `#${n}`, n);
    wrong.push(...(await issueBodyChecks(page, scene.payloads, `2 列の #${n}`)));
    wrong.push(...(await (ok === null ? richChecks(page, `2 列の #${n}`) : imageChecks(page, `2 列の #${n}`, ok))));
    await shoot(page, scene, suffix);
  }
  const bad = await overflow(page);
  wrong.push(...(await imageExpiryChecks(page, calls, expire, (v) => { failing = v; }, "#wcol","2 列の添付の期限")));
  wrong.push(...(await videoExpiryChecks(page, calls, "#wcol", "2 列の動画の期限")));
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name}${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  await web.close();
});

/**
 * ペインを並べる形（wideScenes）。違う点を返す。cols は期待する列の数、pair は選んだ組（log か issues）。
 * 見出しのバーの下に、2 列は選んだ組の 2 つ（ログと詳細か、イシューとイシューの詳細）を 45:55、3 列は選んだ組の 2 つと残りの組の一覧、4 列は 4 つとも等分に並べ、細い線で区切る。
 * 各列の内容は最大 --content-max。フッターのタブのバーを出さず、本文の下端にステータスバーを置く（statusChecks）。列ごとの見出しの段はなく、シートも開かない。
 * 見出しのバーは 1 段。3 列は選んだ組の 2 列分と残りの 1 列分、4 列は半分ずつに、列の境目で分ける。分けたバーの下の線の高さは揃え、ドロワーを並べていればその見出しの段とも揃える。
 * 2 列・3 列は、選んだ組の側の右端に「ログ | イシュー」の切り替え（下のタブと同じ .tablist）を置き、その 48px 左にその組の操作を置く。4 列は切り替えを出さない。
 * ログの側の操作は絞り込み（どの幅も「⏷ すべて ⌄」の 1 つのボタン。4 列は左のバーの右端）、イシューの側はマージ権の切り替え（⚿ なし｜イシュー｜すべて）。
 */
async function wideLayout(page, scene, cols, pair = "log") {
  const wrong = [];
  const at = await page.evaluate(() => {
    const colorOf = window.__color;
    const r = (el) => el && el.getBoundingClientRect();
    const wcs = [...document.querySelectorAll("#view .wcols > .wc")];
    const css = getComputedStyle(document.documentElement);
    const max = parseFloat(css.getPropertyValue("--content-max"));
    const docked = document.documentElement.classList.contains("den-dock");
    const dhead = docked ? r(document.querySelector(".dhead")) : null;
    const bands = [...document.querySelectorAll("#view .wcols > .bhead")];
    const feed = document.getElementById("feedBox");
    const seg = document.querySelector("#view .wcols > .bhead .mseg");
    const sw = document.querySelector("#view .wcols > .bhead .bswitch");
    // 1px の線。コンソールを縮めて描く画面（大きな画面）では、ブラウザが画面の 1px に丸めるので、コンソールの px では 1px から 1 / 倍率 px になる
    const z = document.documentElement.currentCSSZoom || 1;
    const hair = (w) => parseFloat(w) >= 1 - 1e-3 && parseFloat(w) <= 1 / z + 1e-3;
    // バーの部品の左端・右端と、どのバーにあるか（0 は左のバー）
    const bandOf = (el) => (el ? bands.findIndex((b) => b.contains(el)) : -1);
    const ctl = sw && sw.previousElementSibling;
    return {
      kinds: wcs.map((c) => (c.classList.contains("wlog") ? "log" : c.classList.contains("zcol") ? "detail" : c.classList.contains("wcolsec") ? "issues" : c.classList.contains("icol") ? "issue" : "?")),
      widths: wcs.map((c) => Math.round(r(c).width)),
      edges: wcs.map((c) => [r(c).left, r(c).right]),
      lines: wcs.slice(1).every((c) => hair(getComputedStyle(c).borderLeftWidth) && getComputedStyle(c).borderLeftColor === colorOf("--line")),
      inner: [r(document.querySelector(".wlog > .logsec")), r(document.querySelector("#wcol > .worksec")), r(document.querySelector(".zcol .ztl")), r(document.querySelector(".icol .ihd"))].filter(Boolean).every((b) => b.width <= max * z + 0.5), // 画面の px で測るので、最大幅にも倍率を掛ける
      heads: [...bands, ...document.querySelectorAll(".wcols .chead")].map((h, i) => ({ bottom: r(h).bottom, line: getComputedStyle(h).borderBottomColor === colorOf("--line") && hair(getComputedStyle(h).borderBottomWidth), text: h.classList.contains("bhead") ? `帯 ${i + 1}` : h.textContent.trim() })),
      chead: document.querySelectorAll(".wcols .chead, .wcols .ihead").length,
      bands: bands.map((b) => [r(b).left, r(b).right]),
      dheadBottom: dhead ? dhead.bottom : null,
      dheadLine: getComputedStyle(document.querySelector(".dhead")).borderBottomColor === colorOf("--line"),
      seg: seg ? { text: [...seg.querySelectorAll("[data-merge-mode]")].map((b) => [...b.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("")).join(), key: !!seg.querySelector(".mkey svg"), band: bandOf(seg) } : null,
      // 切り替え。バーのほかの切り替えと同じ .seg で、「ログ」「イシュー」（アイコンと件数は付けない）。選んでいる組を選んだ形（aria-pressed）にする
      sw: sw ? {
        tabs: [...sw.querySelectorAll("[data-tab]")].map((b) => `${b.dataset.tab}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`).join(),
        list: sw.classList.contains("seg") && !sw.querySelector("svg, .tn") && [...sw.querySelectorAll("button")].every((b) => getComputedStyle(b).fontSize === "14px"),
        band: bandOf(sw),
        right: r(bands[bandOf(sw)]).right - r(sw).right,
        // 左の操作との間（コンソールの px）
        gap: ctl ? (r(sw).left - r(ctl).right) / z : null,
        // 外寸の高さ（コンソールの px）と、絞り込みのボタンとの上下の端のずれ（画面の px）
        height: r(sw).height / z,
        // 絞り込みのボタンとマージ権の切り替えとの、上下の端のずれ（画面の px）
        edges: [document.getElementById("feedPick"), seg].filter(Boolean).map((el) => Math.max(Math.abs(r(sw).top - r(el).top), Math.abs(r(sw).bottom - r(el).bottom))),
      } : null,
      feed: feed ? {
        // バーに出す切り替え（「すべて｜重要」はメニューの中だけ）
        presets: [...feed.querySelectorAll(".seg button")].filter((b) => !b.closest("#feedMenu")).length,
        one: feed.classList.contains("bpickwrap") ? { label: document.getElementById("feedPick").getAttribute("aria-label"), funnel: !!document.querySelector("#feedPick > svg"), text: document.querySelector("#feedPick .bpl")?.textContent ?? null } : null,
        band: bandOf(feed),
        right: bandOf(feed) >= 0 ? r(bands[bandOf(feed)]).right - r(feed).right : null,
      } : null,
      tabs: !!document.querySelector("#statusbar .tablist"),
      sheet: !!document.getElementById("zoomSheet") || !!document.querySelector(".zcol .chead"),
      // コンソールを描く倍率（大きな画面では 0.875）。画面の座標で測る余白に掛ける
      z,
      scrollers: ["flow", "wcol", "zoomScroll", "issueScroll"].filter((id) => document.getElementById(id)).map((id) => [id, getComputedStyle(document.getElementById(id)).overflowY]),
    };
  });
  const log = pair === "log";
  const expect = cols === 2 ? (log ? ["log", "detail"] : ["issues", "issue"]) : cols === 3 ? (log ? ["log", "detail", "issues"] : ["log", "issues", "issue"]) : ["log", "detail", "issues", "issue"];
  if (at.kinds.join() !== expect.join()) return [`列が ${expect.join("・")} でない: ${at.kinds.join("・")}`];
  if (cols >= 3 && Math.max(...at.widths) - Math.min(...at.widths) > 1) wrong.push(`列が等分でない: ${at.widths.join(", ")}`);
  // 2 列は 45:55（間の線の分は右の列に入る）
  if (cols === 2 && Math.abs(at.widths[0] / (at.widths[0] + at.widths[1]) - 0.45) > 0.005) wrong.push(`2 列が 45:55 でない: ${at.widths.join(", ")}`);
  if (!at.lines) wrong.push("列の間に --line の 1px の線がない");
  if (!at.inner) wrong.push("列の中身が最大幅を超える");
  for (const [id, y] of at.scrollers) if (y !== "auto") wrong.push(`${id} が列の中でスクロールしない: ${y}`);
  if (at.chead) wrong.push(`列ごとの見出しの段がある: ${at.chead}`);
  // バーの分け目は列の境目。2 列は 1 つ、3 列は選んだ組の 2 列分と残りの 1 列分、4 列は半分ずつ
  const spans = cols === 2 ? [2] : cols === 3 ? (log ? [2, 1] : [1, 2]) : [2, 2];
  const want = spans.map((n, i) => { const from = spans.slice(0, i).reduce((a, b) => a + b, 0); return [at.edges[from][0], at.edges[from + n - 1][1]]; });
  if (at.bands.length !== want.length || at.bands.some(([l, rr], i) => Math.abs(l - want[i][0]) >= 1 || Math.abs(rr - want[i][1]) >= 1)) wrong.push(`見出しの帯が列の境目で分かれていない: ${JSON.stringify(at.bands)}（${JSON.stringify(want)}）`);
  const chosen = cols === 3 && !log ? 1 : 0; // 選んだ組の側のバー
  if (cols === 4) {
    if (at.sw) wrong.push("4 列で、帯に切り替えを出している");
  } else if (!at.sw || !at.sw.list || at.sw.tabs !== (log ? "log*,issues" : "log,issues*") || at.sw.band !== chosen || Math.abs(at.sw.right - (cols === 2 ? 4 : 8) * at.z) > 1) {
    wrong.push(`選んだ組の帯の右端に「ログ | イシュー」の切り替え（帯のほかの切り替えと同じ形）がない: ${JSON.stringify(at.sw)}`);
  } else if (!(cols === 3 && !log) && Math.abs(at.sw.gap - 48) > 0.5) wrong.push(`切り替えとその左の操作の間が 48px でない: ${at.sw.gap}`);
  // 3 列の「イシュー」は、2 列分のバーの左にマージ権、右端に切り替え（間は空ける）
  // 切り替えの外寸は、絞り込みのボタンと同じ 40px で、絞り込みとマージ権と上下の端がそろう
  if (at.sw && Math.abs(at.sw.height - 40) > 0.5) wrong.push(`切り替えの外寸の高さが 40px でない: ${at.sw.height}`);
  if (at.sw && at.sw.edges.some((e) => e > 0.5)) wrong.push(`切り替えと絞り込み・マージ権の上下の端がそろわない: ${at.sw.edges.join(", ")}`);
  // マージ権の切り替えは、イシューの側のバー（2 列はイシューの組のとき）
  const mergeBand = cols === 2 ? (log ? -1 : 0) : 1;
  if (mergeBand < 0 ? at.seg : !at.seg || at.seg.text !== "なし,イシュー,すべて" || !at.seg.key || at.seg.band !== mergeBand) wrong.push(`マージ権の切り替え（⚿ なし｜イシュー｜すべて）の置き場所が違う: ${JSON.stringify(at.seg)}`);
  // 絞り込みは、ログの側のバー（2 列はログの組のとき）。どの幅も「⏷ すべて ⌄」の 1 つのボタンで、バーに「すべて｜重要」を出さない（#753）
  const feedBand = cols === 2 && !log ? -1 : 0;
  if (feedBand < 0) {
    if (at.feed) wrong.push("2 列の「イシュー」で、帯に絞り込みがある");
  } else if (!at.feed?.one || at.feed.one.label !== "絞り込み（すべて）" || !at.feed.one.funnel || at.feed.one.text !== "すべて" || at.feed.band !== 0 || at.feed.presets) {
    wrong.push(`見出しの帯に「⏷ すべて ⌄」の 1 つのボタンがない: ${JSON.stringify(at.feed)}`);
  } else if (cols === 4 && Math.abs(at.feed.right - 8 * at.z) > 1) wrong.push(`4 列で、絞り込みが左の帯の右端にない: ${at.feed.right}`);
  const lineAt = at.heads[0]?.bottom;
  for (const h of at.heads) {
    if (Math.abs(h.bottom - lineAt) >= 0.5) wrong.push(`「${h.text}」の見出しの線がほかの見出しの線と揃わない: ${h.bottom} / ${lineAt}`);
    if (at.dheadBottom !== null && Math.abs(h.bottom - at.dheadBottom) >= 0.5) wrong.push(`「${h.text}」の見出しの線がドロワーの見出しの線と揃わない: ${h.bottom} / ${at.dheadBottom}`);
    if (!h.line || !at.dheadLine) wrong.push(`「${h.text}」の見出しの下に --line の 1px の線がない`);
  }
  if (at.tabs) wrong.push("フッターにタブの帯を出している");
  if (at.sheet) wrong.push("詳細のシートを開いているか、詳細の列に見出しの段がある");
  return wrong;
}

/**
 * ペインを並べる幅で、ドロワーの見出しの「☰」でドロワーをたたむ。たたむと本文の見出しのバーの左端に、ドロワーの「☰」と同じ位置で「☰」を出し、
 * 本文はウィンドウの幅いっぱいに広がる（列の数は cols。1440px では 3 列から 4 列になる）。たたんだ形は保存する。違う点を返す。
 */
async function dockChecks(page, cols) {
  const wrong = [];
  const before = await page.evaluate(() => {
    const m = document.getElementById("drawerMenu").getBoundingClientRect();
    return { left: m.left, top: m.top, band: !!document.getElementById("drawerBtn"), count: !!document.querySelector("#donline, .dhead .dcount") };
  });
  if (before.band) wrong.push("ドロワーを出しているのに、本文の見出しの帯に「☰」がある");
  if (before.count) wrong.push("ドロワーの見出しに「オンライン n/m」がある");
  await page.click("#drawerMenu");
  await page.waitForFunction(() => !document.documentElement.classList.contains("den-dock"));
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => {
    const b = document.getElementById("drawerBtn")?.getBoundingClientRect();
    const band = document.getElementById("bhead").getBoundingClientRect();
    return { left: b?.left ?? null, top: b?.top ?? null, bandLeft: band.left, cols: document.querySelectorAll("#view .wcols > .wc").length, drawer: getComputedStyle(document.getElementById("drawer")).visibility, saved: localStorage.getItem("den-dock") };
  });
  if (after.left === null) wrong.push("たたんでも、本文の見出しの帯に「☰」がない");
  else if (Math.abs(after.left - before.left) >= 0.5 || Math.abs(after.top - before.top) >= 0.5) wrong.push(`帯の「☰」がドロワーの「☰」と同じ位置にない: ${JSON.stringify({ before, after })}`);
  if (Math.abs(after.bandLeft) >= 0.5) wrong.push(`たたんでも本文が左端から始まらない: ${after.bandLeft}`);
  if (after.cols !== cols) wrong.push(`たたんだ後の列の数が ${cols} でない: ${after.cols}`);
  if (after.drawer !== "hidden") wrong.push("たたんでもドロワーが見えている");
  if (after.saved !== "false") wrong.push(`たたんだ形を保存していない: ${after.saved}`);
  return wrong;
}

/**
 * イシューの列の一覧の初めの位置。一番古い閉じた PR の行が一覧の上端（見出しのバーの線の下）に来る位置で、「前を読み込んでいます」のマークはその上に隠れる。違う点を返す。
 */
async function issuesStartChecks(page) {
  const wrong = [];
  const c = await page.evaluate(() => {
    const el = document.getElementById("wcol");
    const line = el.getBoundingClientRect().top;
    const mark = el.querySelector(".worksec > .wolder");
    const first = el.querySelector(".worksec > .work > li");
    return { mark: mark && Math.round(mark.getBoundingClientRect().bottom - line), row: first && Math.round(first.getBoundingClientRect().top - line) };
  });
  if (c.mark === null) wrong.push("イシューの一覧に「前を読み込んでいます」の印がない");
  else if (c.mark > 0) wrong.push(`イシューの一覧の初めの位置で、印が見出しの線の下に見えている: ${JSON.stringify(c)}`);
  if (c.row === null || Math.abs(c.row) > 1) wrong.push(`イシューの一覧の初めの位置で、一番古い閉じた PR の行が見出しの線のすぐ下にない: ${JSON.stringify(c)}`);
  return wrong;
}

/**
 * 「イシュー」の組（2 列・3 列）。バーの「ログ | イシュー」の「イシュー」を押して替え、並べ方を確かめて <場面>-issues に撮る。
 * イシューの詳細は、何も選んでいなければ「イシュー」の先頭の issue（タイトル・番号と「GitHub で開く ↗」）。行を押すと差し替え、その行にマークを付ける（<場面>-issue）。
 * 3 列では、ログの行を押すと右からのドロワーで詳細を出す（<場面>-side-detail）。終わったら「ログ」に戻す。違う点を返す。
 */
async function issuesPairChecks(page, scene, cols) {
  const wrong = [];
  await page.click("#tab-issues");
  await page.waitForFunction(() => { const w = document.querySelector("#wcol .worksec"); return !!w && !w.textContent.includes("読み込み中"); });
  await page.waitForTimeout(400);
  wrong.push(...(await wideLayout(page, scene, cols, "issues")));
  wrong.push(...(await issuesStartChecks(page)));
  const shown = () => page.evaluate(() => ({ n: document.querySelector("#issueScroll .ittl .wn")?.textContent ?? null, link: document.querySelector("#issueScroll .ilink")?.textContent.trim() ?? null, sel: [...document.querySelectorAll("#wcol .wrow.sel [data-issue]")].map((b) => b.dataset.issue).join() }));
  let s = await shown();
  if (s.n !== `#${scene.wide.first}` || s.link !== "GitHub で開く" || s.sel !== String(scene.wide.first)) wrong.push(`何も選んでいないとき、イシューの詳細が「イシュー」の先頭（#${scene.wide.first}）でない: ${JSON.stringify(s)}`);
  await shoot(page, scene, "issues");
  await page.$eval(`#wcol [data-issue="${scene.wide.pick}"]`, (el) => el.click());
  await page.waitForTimeout(300);
  s = await shown();
  if (s.n !== `#${scene.wide.pick}` || s.sel !== String(scene.wide.pick)) wrong.push(`行を押してもイシューの詳細を差し替えない: ${JSON.stringify(s)}`);
  wrong.push(...(await issueBodyChecks(page, scene.payloads, `${cols} 列のイシューの詳細`)));
  await shoot(page, scene, "issue");
  if (cols === 3) {
    await page.$eval(`#flow [data-zoom="${scene.wide.row}"]`, (el) => el.click());
    await page.waitForSelector(`#sideDrawer #zoomScroll .zi.sel[data-seq="${scene.wide.row}"]`).catch(() => wrong.push("3 列の「イシュー」でログの行を押しても、右から詳細を出さない"));
    await page.waitForTimeout(500);
    wrong.push(...(await sideChecks(page)).map((w) => `右からの詳細: ${w}`));
    await shoot(page, scene, "side-detail");
    await page.click("#sideClose");
    await page.waitForTimeout(300);
    if (await page.$("#sideDrawer")) wrong.push("閉じるボタンで右からのドロワーが閉じない");
  }
  await page.click("#tab-log");
  await page.waitForSelector("#flow .stream > li");
  await page.waitForTimeout(300);
  return wrong;
}

/**
 * 3 列の右からのドロワー。画面の右端に上端から下端まで、1 列分の幅で出し、左の縁に影を付ける。後ろは暗くしない（押せるまま）。
 * 右上に閉じるボタン（44px）を重ね、下の内容（タイトル、記録の頭）は閉じるボタンに潜らない。違う点を返す。
 */
async function sideChecks(page) {
  const wrong = [];
  const d = await page.evaluate(() => {
    const r = (el) => el.getBoundingClientRect();
    const el = document.getElementById("sideDrawer");
    const dr = r(el), c = r(document.getElementById("sideClose"));
    const col = r(document.querySelector("#view .wcols > .wc:last-child"));
    const s = getComputedStyle(el);
    const z = document.documentElement.currentCSSZoom || 1;
    // 詳細は押した項目を真ん中に置くので、潜らないかを見るのはイシューの詳細のタイトルだけ（詳細は上の余白で閉じるボタンの下をあける）
    const first = el.querySelector(".ittl");
    return {
      width: dr.width, col: col.width, top: dr.top, bottom: dr.bottom, h: innerHeight, right: dr.right, w: innerWidth,
      shadow: s.boxShadow !== "none" && /-\d/.test(s.boxShadow),
      close: [Math.round(c.width / z), Math.round(c.height / z)].join("x"), label: document.getElementById("sideClose").getAttribute("aria-label"),
      // 後ろの列を押せるか（ドロワーの外の要素が、その場所の一番上にある）
      through: document.elementFromPoint(dr.left - 20, dr.top + dr.height / 2)?.closest("#sideDrawer, .iscrim, .scrim") === null,
      under: first ? r(first).top < c.bottom - 1 && r(first).right > c.left + 1 : false,
    };
  });
  if (Math.abs(d.width - d.col) > 1.5) wrong.push(`幅が 1 列分でない: ${d.width} / ${d.col}`);
  if (Math.abs(d.top) > 0.5 || Math.abs(d.bottom - d.h) > 0.5 || Math.abs(d.right - d.w) > 0.5) wrong.push(`画面の右に上端から下端までない: ${JSON.stringify(d)}`);
  if (!d.shadow) wrong.push("左の縁に影がない");
  if (d.close !== "44x44" || !d.label?.endsWith("を閉じる")) wrong.push(`右上に 44px の閉じるボタンがない: ${d.close} ${d.label}`);
  if (!d.through) wrong.push("後ろを暗くしているか、後ろを押せない");
  if (d.under) wrong.push("中身の頭が閉じるボタンの下に潜っている");
  return wrong;
}

// ペインを並べる幅。Windows の実機の大きさ（倍率 2）で撮る。どちらも大きな画面なのでコンソールは 0.875 倍。
// wide-<明暗>-1440 は画面 1440×960 で、ドロワーを並べて 3 列（ログ・詳細・イシュー）。イシューの行を押すと右からイシューの詳細を出す（-side-issue）。
// 「イシュー」に替えた形（ログ・イシュー・イシューの詳細。-issues、行を押した -issue、ログの行を押して右から詳細を出した -side-detail）と、ドロワーをたたんだ 4 列（-folded）も撮る。
// -960 は 90 度回した画面 960×1440 で 2 列（「ログ」はログと詳細、「イシュー」はイシューとイシューの詳細を 45:55。-960-issues・-960-issue）。
// ドロワーは並べられないので、重ねて出した形を撮る（-960-drawer）。ペインの並べ方とドロワーを並べるかが、決めた幅の前後で切り替わり、横スクロールが出ないことも確かめる。
// 詳細の列は一番新しい記録を一番下に見せ、3 列ではログの行を押すとシートを開かずに詳細の列を差し替える（-1440-row）
for (const scene of wideScenes) {
  for (const { width, height, cols } of [{ ...LARGE_SCREEN, cols: 3 }, { width: LARGE_SCREEN.height, height: LARGE_SCREEN.width, cols: 2 }]) job(scene.name, async (browser) => {
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    await context.addInitScript(colorHelper);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page,{ scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#flow .stream > li");
    // 一覧が届いた（3 列はイシューの列。2 列は「イシュー」に替えたときに待つ）
    await page.waitForFunction(() => { const w = document.querySelector("#wcol .worksec"); return w ? !w.textContent.includes("読み込み中") : !!document.querySelector("#tab-issues"); });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector("#zoomScroll .ztl");
    await page.waitForTimeout(300);
    const wrong = await wideLayout(page, scene, cols);
    wrong.push(...(await statusChecks(page, scene)).map((w) => `ステータスバー: ${w}`));
    wrong.push(...(await bandChecks(page, scene)).map((w) => `見出しの帯: ${w}`));
    // コンソールの倍率は、大きな画面の倍率（--large-zoom）
    const { zoom, large } = await page.evaluate(() => ({ zoom: document.documentElement.currentCSSZoom || 1, large: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--large-zoom")) }));
    if (!(large > 0 && large < 1)) wrong.push(`--large-zoom が読めない: ${large}`);
    if (zoom !== large) wrong.push(`画面 ${width}×${height} で、盤の倍率が --large-zoom（${large}）でない: ${zoom}`);
    // 横向き（1440px）は、初めはドロワーを本文の横に並べて出す。縦向き（960px）はドロワーを並べられない（☰ で本文の上に重ねて出す）
    const dockable = cols === 3;
    if ((await page.evaluate(() => document.documentElement.classList.contains("den-dock"))) !== dockable) wrong.push(dockable ? "初めにドロワーを本文の横に並べていない" : "ドロワーを並べられない幅で並べている");
    if (cols === 3) wrong.push(...(await issuesStartChecks(page)));
    // 何も押していなければ、一番新しい記録を一番下に見せ、マークを付けない
    {
      const z = await page.evaluate(() => {
        const el = document.getElementById("zoomScroll");
        const last = [...el.querySelectorAll(".ztl > li.zi")].at(-1);
        return { last: last && Number(last.dataset.seq), rest: el.scrollHeight - el.clientHeight - el.scrollTop, sel: !!el.querySelector(".zi.sel"), close: !!document.getElementById("zoomClose") };
      });
      if (z.last !== scene.wide.newest || z.rest >= 2) wrong.push(`詳細の列が一番新しい出来事を一番下に見せていない: ${JSON.stringify(z)}`);
      if (z.sel) wrong.push("何も押していないのに詳細の列に印がある");
      if (z.close) wrong.push("詳細の列に閉じるボタンがある");
    }
    await shoot(page, scene);
    if (cols === 3) {
      // ログの行を押すと、シートを開かずに詳細の列を差し替え、押した項目を真ん中に置いてマークを付ける
      await page.$eval(`#flow [data-zoom="${scene.wide.row}"]`, (el) => el.click());
      await page.waitForFunction((seq) => !!document.querySelector(`#zoomScroll .zi.sel[data-seq="${seq}"]`), scene.wide.row);
      await page.waitForTimeout(400);
      const z = await page.evaluate(() => {
        const el = document.getElementById("zoomScroll");
        const sel = el.querySelector(".zi.sel");
        const box = el.getBoundingClientRect(), sr = sel.getBoundingClientRect();
        const line = getComputedStyle(sel, "::before");
        // 端で詰まる（上の端か下の端に着いた）ときは、真ん中まで動かせない
        const clamped = el.scrollTop < 1 || el.scrollHeight - el.clientHeight - el.scrollTop < 1;
        const seen = sr.top >= box.top && sr.bottom <= box.bottom;
        // コンソールを縮めて描く画面では、clientHeight はコンソールの px、getBoundingClientRect は画面の px なので、真ん中は画面の px でそろえて測る（clientTop と clientHeight に倍率を掛ける）
        const zoom = document.documentElement.currentCSSZoom || 1;
        const mid = box.top + (el.clientTop + el.clientHeight / 2) * zoom;
        return { sheet: !!document.getElementById("zoomSheet"), off: Math.abs(sr.top + sr.height / 2 - mid), clamped, seen, line: line.width === "3px" && line.backgroundColor === window.__color("--accent") };
      });
      if (z.sheet) wrong.push("ログの行を押すとシートを開く");
      if (!z.seen || (z.off > 2 && !z.clamped)) wrong.push(`押した項目が詳細の列の真ん中にない: ${JSON.stringify(z)}`);
      if (!z.line) wrong.push("押した項目の左端に --accent の線がない");
      // Esc で詳細の列を消さない
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (!(await page.evaluate(() => !!document.querySelector("#zoomScroll .zi.sel")))) wrong.push("Esc で詳細の列の中身を消した");
      await shoot(page, scene, "row");
      // イシューの行を押すと、右からイシューの詳細を出す（列にないので）
      await page.$eval(`#wcol [data-issue="${scene.wide.pick}"]`, (el) => el.click());
      await page.waitForSelector("#sideDrawer #issueScroll .ittl").catch(() => wrong.push("3 列の「ログ」でイシューの行を押しても、右からイシューの詳細を出さない"));
      await page.waitForTimeout(400);
      wrong.push(...(await sideChecks(page)).map((w) => `右からのイシューの詳細: ${w}`));
      await shoot(page, scene, "side-issue");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (await page.$("#sideDrawer")) wrong.push("Esc で右からのドロワーが閉じない");
    }
    // 「イシュー」の組（2 列はイシューとイシューの詳細、3 列はログ・イシュー・イシューの詳細）
    wrong.push(...(await issuesPairChecks(page, scene, cols)).map((w) => `「イシュー」: ${w}`));
    if (dockable) {
      // ドロワーの見出しの「☰」でたたむと、本文の見出しのバーの同じ位置に「☰」を出し、4 列にする。「☰」でまた出す
      wrong.push(...(await dockChecks(page, 4)));
      wrong.push(...(await wideLayout(page, scene, 4)).map((w) => `4 列: ${w}`));
      await shoot(page, scene, "folded");
      await page.click("#drawerBtn");
      await page.waitForFunction(() => document.documentElement.classList.contains("den-dock"));
    } else {
      // 並べられない幅では、「☰」で本文の上に重ねて出し、外を押すと閉じる
      wrong.push(...(await openDrawer(page)));
      await page.waitForTimeout(300);
      await shoot(page, scene, "drawer");
      const vw = await page.evaluate(() => innerWidth);
      await page.mouse.click(vw - 20, 400);
      await page.waitForSelector(".drawer:not(.open)", { state: "attached" }).catch(() => wrong.push("外を押してもドロワーを閉じない"));
    }
    const bad = await overflow(page);
    // 切り替わる幅の前後（どれもコンソールの px。ウィンドウの幅はこれに倍率を掛けた値から）。ウィンドウの大きさを変えても倍率は開いたときのまま。
    // ペインを並べる（2 列）のは --two-w から。ドロワーを並べるのは、ドロワーの幅 + --two-w から（それより狭い幅では重ねて出すので、本文はウィンドウの幅いっぱい）。
    // 3 列は、ドロワーを並べていれば（スマホの幅 + 左右の余白）× 3 + ドロワーの幅から。4 列は × 4 + ドロワーの幅から
    const px = await page.evaluate(() => {
      const css = getComputedStyle(document.documentElement);
      const v = (n) => parseFloat(css.getPropertyValue(n));
      return { two: v("--two-w"), drawer: v("--drawer-w"), three: (v("--phone-w") + v("--gutter") * 2) * 3, four: (v("--phone-w") + v("--gutter") * 2) * 4 };
    });
    if (px.two !== 800 || px.three + px.drawer < 1480 || px.three + px.drawer > 1540) wrong.push(`切り替わる幅が違う: ${JSON.stringify(px)}`);
    const twoAt = Math.ceil(px.two * zoom), dockAt = Math.ceil((px.drawer + px.two) * zoom), threeAt = Math.ceil((px.three + px.drawer) * zoom), fourAt = Math.ceil((px.four + px.drawer) * zoom);
    for (const [w, n, dock] of [[twoAt - 1, 1, false], [twoAt, 2, false], [dockAt - 1, 2, false], [dockAt, 2, true], [threeAt - 1, 2, true], [threeAt, 3, true], [fourAt - 1, 3, true], [fourAt, 4, true]]) {
      await page.setViewportSize({ width: w, height });
      await page.waitForTimeout(150);
      const got = await page.evaluate(() => ({ n: document.querySelectorAll("#view .wcols > .wc").length, tabs: !!document.querySelector("#statusbar .tablist"), cls: document.documentElement.classList.contains("den-cols"), dock: document.documentElement.classList.contains("den-dock") }));
      const now = got.n || 1;
      if (now !== n) wrong.push(`幅 ${w}px で ${n} 列でない: ${now}`);
      if (got.tabs !== (n === 1) || got.cls !== (n > 1)) wrong.push(`幅 ${w}px でフッターのタブの帯の出し方が違う: ${JSON.stringify(got)}`);
      if (got.dock !== dock) wrong.push(`幅 ${w}px で、ドロワーを${got.dock ? "並べている" : "並べていない"}`);
      if (n > 1) wrong.push(...(await wideLayout(page, scene, n)).map((x) => `幅 ${w}px: ${x}`), ...(await statusChecks(page, scene)).map((x) => `幅 ${w}px: ステータスバー: ${x}`));
      bad.push(...(await overflow(page)).map((x) => `${x}（${w}px）`));
    }
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 4 列（1920×1080。ドロワーを並べる）で、見出しのバーの「⏷ すべて ⌄」から絞り込みのメニューを開いて撮る（feed-pulldown-wide[-dark]-1920）。
// 1 列と同じく、ボタンの真下に右端を揃えて開き、一番上に「すべて｜重要」、tool は web の後ろ、一番下に押せない question。tool の記録にはツールボックスのアイコン
for (const scene of feedWideScenes) job(scene.name, async (browser) => {
  const width = 1920, height = 1080;
  const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  await context.addInitScript(colorHelper);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.waitForFunction(() => { const w = document.querySelector("#wcol .worksec"); return !!w && !w.textContent.includes("読み込み中"); });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const wrong = [];
  const cols = await page.evaluate(() => document.querySelectorAll("#view .wcols > .wc").length);
  if (cols !== 4) wrong.push(`4 列でない: ${cols}`);
  wrong.push(...(await wideLayout(page, scene, 4)));
  const texts = await page.$$eval("#flow .stream > .ev .evt", (els) => els.map((el) => el.textContent));
  if (texts.join() !== [...scene.feed].reverse().join()) wrong.push(`出来事の並びが違う: ${texts.join(", ")}`);
  const tool = await page.$$eval("#flow .stream > .ev", (lis) => lis.filter((li) => li.querySelector(".ics .ic.tool svg rect")).map((li) => li.querySelector(".evt").textContent));
  if (tool.join() !== [...scene.tool].reverse().join()) wrong.push(`tool の出来事にツールボックスのアイコンが付いていない: ${tool.join(", ")}`);
  await page.click("#feedPick");
  await page.waitForSelector("#feedMenu:not([hidden])");
  const at = await page.evaluate(() => {
    const z = document.documentElement.currentCSSZoom || 1;
    const btn = document.getElementById("feedPick").getBoundingClientRect();
    const el = document.getElementById("feedMenu");
    const menu = el.getBoundingClientRect();
    const seg = el.querySelector(".seg");
    return {
      right: Math.round(btn.right - menu.right),
      top: Math.round((menu.top - btn.bottom) / z),
      width: Math.round(menu.width / z),
      first: el.firstElementChild === seg,
      presets: [...seg.querySelectorAll("button")].map((b) => `${b.textContent}${b.getAttribute("aria-checked") === "true" ? "*" : ""}`).join(),
      tags: [...el.querySelectorAll("[data-feed-tag]")].map((r) => r.dataset.feedTag),
      checked: [...el.querySelectorAll("[data-feed-tag]")].filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.dataset.feedTag),
      label: document.getElementById("feedPick").getAttribute("aria-label"),
    };
  });
  if (at.right !== 0 || at.top !== 6) wrong.push(`メニューがボタンの 6px 下に、右端を揃えて開かない: 右 ${at.right}px、上 ${at.top}px`);
  if (at.width !== 224) wrong.push(`メニューが幅 224px でない: ${at.width}`);
  if (!at.first || at.presets !== "すべて*,重要") wrong.push(`メニューの一番上に「すべて | 重要」がない: ${at.presets}`);
  if (at.tags.join() !== TAG_ORDER.join() || at.checked.join() !== TAG_ORDER.join()) wrong.push(`タグのメニューの並びか選びが違う: ${at.tags.join()} / ${at.checked.join()}`);
  if (at.label !== "絞り込み（すべて）") wrong.push(`ボタンの読み上げ名が違う: ${at.label}`);
  wrong.push(...(await feedMenuExtraChecks(page)));
  await shoot(page, scene);
  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
});

/**
 * PR のレビューの指摘（#541）がイシューの詳細に合っているか。指摘のある PR（f.pick）を出しているときに呼ぶ。違う点を返す。
 * 見出し: 番号・タイトル、「#<issue> の PR · <ブランチ> · 指摘 n」、「本文 ↗」（PR のページ）・「変更ファイル ↗」（/files）。
 * 段: 新しい回を上に「n 回目 · n 件」と時刻。1 件: 左に状態のマーク（囲みなし）、要約の頭に「#53-d」（番号は --muted、記号は --fg の太字の等幅）、
 * いちばん下の段に状態の字のタグと出どころ。マークとタグの色: 未定・見送りは灰（--muted）、採用は --accent、直したは --ok、別 issue には --split。
 */
async function findingsChecks(page, f) {
  const wrong = [];
  const got = await page.evaluate(() => {
    const c = window.__color;
    const root = document.getElementById("issueScroll");
    const st = (el) => (el ? getComputedStyle(el) : null);
    return {
      title: root.querySelector(".ittl")?.textContent ?? null,
      meta: root.querySelector(".imeta")?.textContent ?? null,
      links: [...root.querySelectorAll(".ilinks a")].map((a) => [a.textContent.trim(), a.getAttribute("href"), a.target]),
      rounds: [...root.querySelectorAll(".frh")].map((h) => [...h.querySelectorAll("span")].map((s) => s.textContent).join("")),
      times: [...root.querySelectorAll(".frh .frat")].map((t) => t.textContent),
      items: [...root.querySelectorAll(".fi")].map((li) => {
        const mk = li.querySelector(".fmk"), tag = li.querySelector(".fst"), rf = li.querySelector(".frf"), b = rf?.querySelector("b");
        const color = st(mk).color;
        return {
          ref: li.dataset.ref, state: [...mk.classList].find((k) => k !== "fmk"), label: mk.getAttribute("aria-label"), tag: tag?.textContent ?? null,
          same: color === st(tag).color, color: Object.entries({ muted: "--muted", accent: "--accent", ok: "--ok", split: "--split" }).find(([, v]) => c(v) === color)?.[0] ?? color,
          border: st(mk).borderStyle !== "none" && st(mk).borderWidth !== "0px",
          // マークの線が SVG の要素として描けている（幅と高さのどちらかがある）
          drawn: [...mk.querySelectorAll("svg path")].some((p) => p instanceof SVGPathElement && (p.getBBox().width > 0 || p.getBBox().height > 0)),
          ref2: rf ? { num: st(rf).color === c("--muted"), sym: st(b).color === c("--fg") && Number(st(b).fontWeight) >= 600 && st(rf).fontFamily === window.__mono(), text: rf.textContent } : null,
          last: li.querySelector(".fb > p:last-child")?.classList.contains("fsrc") ?? false,
        };
      }),
    };
  });
  const url = `https://github.com/example/den/pull/${f.pick}`;
  if (!got.title?.startsWith(`#${f.pick} `)) wrong.push(`見出しの番号・題が違う: ${got.title}`);
  if (got.meta !== `#${f.issue} の PR · ${f.branch} · 指摘 ${f.count}`) wrong.push(`見出しの閉じる issue・ブランチ・件数が違う: ${got.meta}`);
  if (JSON.stringify(got.links) !== JSON.stringify([["本文", url, "_blank"], ["変更ファイル", `${url}/files`, "_blank"]])) wrong.push(`「本文 ↗」「変更ファイル ↗」が違う: ${JSON.stringify(got.links)}`);
  if (JSON.stringify(got.rounds) !== JSON.stringify(f.rounds)) wrong.push(`回の段が新しい順の「n 回目 · n 件」でない: ${JSON.stringify(got.rounds)}`);
  if (got.times.length !== f.rounds.length || !got.times.every((t) => /^\d+\/\d+ \d\d:\d\d$/.test(t))) wrong.push(`段の時刻が違う: ${JSON.stringify(got.times)}`);
  if (JSON.stringify(got.items.map((i) => i.ref)) !== JSON.stringify(f.refs)) wrong.push(`指摘の並びが違う（ほかの PR の回が混じる？）: ${JSON.stringify(got.items.map((i) => i.ref))}`);
  if (JSON.stringify(got.items.map((i) => i.state)) !== JSON.stringify(f.states)) wrong.push(`状態の印が違う: ${JSON.stringify(got.items.map((i) => i.state))}`);
  const COLOR = { open: "muted", declined: "muted", accepted: "accent", fixed: "ok", split: "split" };
  const LABEL = { open: "未定", declined: "見送り", accepted: "採用", fixed: "直した", split: "別 issue に" };
  for (const i of got.items) {
    if (i.color !== COLOR[i.state] || !i.same) wrong.push(`${i.ref} の印とタグの色が違う: ${i.color}${i.same ? "" : "（印とタグで違う）"}`);
    if (i.label !== LABEL[i.state] || i.tag !== LABEL[i.state]) wrong.push(`${i.ref} の状態の字が違う: ${i.label} / ${i.tag}`);
    if (i.border) wrong.push(`${i.ref} の状態の印に囲みがある`);
    if (!i.drawn) wrong.push(`${i.ref} の状態の印が描けていない`);
    if (!i.ref2 || i.ref2.text !== i.ref || !i.ref2.num || !i.ref2.sym) wrong.push(`${i.ref} の参照の形が違う: ${JSON.stringify(i.ref2)}`);
    if (!i.last) wrong.push(`${i.ref} のいちばん下の段が、状態のタグと出どころでない`);
  }
  return wrong;
}

// PR のレビューの指摘（#541）。1 列（Fold を閉じた 444×970）で、PR の行の「指摘 n」のバッジ、PR の行を押したイシューの詳細（findings-<明暗>-444-pr）、
// 指摘のない PR（-444-none）を撮る。指摘の状態が替わって daemon.findings_rev が上がったら読み直すことも確かめる。
// 4 列（1920×1080。ドロワーを並べる）のイシューの詳細の列も撮る（findings-<明暗>-1920）。just shots findings で、これだけを撮れる
for (const scene of findingsScenes) {
  for (const size of [{ width: 444, height: 970, cols: 1 }, { width: 1920, height: 1080, cols: 4 }]) job(scene.name, (browser) => findingsShot(browser, scene, size));
}
async function findingsShot(browser, scene, { width, height, cols }) {
    const f = scene.findings;
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads });
    // 1 列では、指摘のない PR が閉じる issue を初めは読めなくする（読めなかった表示と、つなぎ直したら読み直すことを確かめる）
    if (cols === 1) await page.addInitScript((n) => { window.__findingsFail = [n]; }, f.noneIssue);
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#flow .stream > li");
    await page.evaluate(() => document.fonts.ready);
    const wrong = [];
    if (cols === 1) await page.click("#tab-issues");
    const row = (n) => `.worksec [data-issue="${n}"]`;
    // バッジは、指摘を読み終えたら指摘のある PR の行にだけ付く
    await page.waitForSelector(`${row(f.pick)} .wfc`).catch(() => wrong.push("指摘のある PR の行に「指摘 n」の札が付かない"));
    // 指摘のなかった回だけの PR には「指摘なし」のバッジ。回のない PR にはバッジを付けない
    await page.waitForSelector(`${row(f.zero)} .wfc`).catch(() => wrong.push("指摘のなかった回だけの PR の行に「指摘なし」の札が付かない"));
    await page.waitForSelector(`${row(f.bare.pr)} .wfc`).catch(() => wrong.push("閉じる issue のない PR の行に「指摘 n」の札が付かない"));
    const badges = await page.evaluate(() => [...document.querySelectorAll(".worksec .wopen")].filter((b) => b.querySelector(".wfc")).map((b) => [b.dataset.issue, b.querySelector(".wfc").textContent]).sort());
    const wantBadges = [[String(f.zero), "指摘なし"], [String(f.bare.pr), `指摘 ${f.bare.count}`], [String(f.pick), `指摘 ${f.count}`]].sort();
    if (JSON.stringify(badges) !== JSON.stringify(wantBadges)) wrong.push(`「指摘 n」の札が違う: ${JSON.stringify(badges)}`);
    // 読み直し（読めなかった issue、つなぎ直し）で同じ issue を 2 度呼ぶことがあるので、重なりを除いて比べる。閉じる issue のない PR（#97・#98）は PR の番号で読む
    const asked = await page.evaluate(() => [...new Set(window.__calls.filter((c) => c.tool === "list_findings").map((c) => c.input.issue))].sort((a, b) => a - b));
    if (JSON.stringify(asked) !== "[53,54,90,97,98]") wrong.push(`list_findings の読み方が違う（PR が閉じる issue ごとに 1 回。閉じる issue のない PR は PR の番号）: ${JSON.stringify(asked)}`);
    if (cols === 1) await shoot(page, scene, "issues");
    await page.click(row(f.pick));
    await page.waitForSelector("#issueScroll .frounds").catch(() => wrong.push("PR の行を押しても、イシューの詳細に指摘を出さない"));
    await page.waitForTimeout(300);
    wrong.push(...(await findingsChecks(page, f)));
    await shoot(page, scene, cols === 1 ? "pr" : undefined);
    // 指摘の状態が替わったら（daemon.findings_rev が上がったら）読み直す
    const last = f.refs.at(-3);
    await page.evaluate(([issue, label]) => window.__setFinding(issue, label, "fixed"), [f.issue, last.split("-")[1]]);
    await page.waitForSelector(`#issueScroll .fi[data-ref="${last}"] .fmk.fixed`, { timeout: 3000 }).catch(() => wrong.push("daemon.findings_rev が上がっても指摘を読み直さない"));
    if (cols === 1) {
      await page.click("#backBtn");
      await page.waitForSelector(".worksec");
    }
    // 指摘のない PR
    await page.click(row(f.none));
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl")?.textContent.startsWith(`#${n} `), f.none);
    await page.waitForTimeout(300);
    if (cols === 1) {
      // 読めなかった issue は「指摘を読み込めませんでした」。バッジと件数は出さない。リビジョンが上がっても読めなければそのまま
      const failed = await page.evaluate(() => ({ meta: document.querySelector("#issueScroll .imeta")?.textContent, empty: document.querySelector("#issueScroll .iempty")?.textContent }));
      if (failed.meta !== `#${f.noneIssue} の PR · fix/${f.noneIssue}` || failed.empty !== "指摘を読み込めませんでした") wrong.push(`読めなかった PR の詳細が違う: ${JSON.stringify(failed)}`);
      // リビジョンが上がって読み直し始めたら（答えが返ってこなくても）「読み込み中…」にする
      await page.evaluate((n) => { window.__findingsFail = []; window.__findingsHang = [n]; }, f.noneIssue);
      await page.evaluate((issue) => window.__setFinding(issue, "b", "fixed"), f.issue);
      await page.waitForFunction(() => document.querySelector("#issueScroll .iempty")?.textContent === "読み込み中…", null, { timeout: 3000 }).catch(() => wrong.push("読めなかった指摘を読み直している間に「読み込み中…」にならない"));
      // 返ってこない読みがあっても、変化の通知をつなぎ直したら、待たずに読み直す
      await page.evaluate(() => { window.__findingsHang = []; window.__sseDrop(); });
      await page.waitForFunction(() => document.querySelector("#issueScroll .iempty")?.textContent === "まだ指摘はありません", null, { timeout: 15000 }).catch(() => wrong.push("つなぎ直しても、読めなかった指摘を読み直さない"));
    }
    const none = await page.evaluate(() => ({ meta: document.querySelector("#issueScroll .imeta")?.textContent, empty: document.querySelector("#issueScroll .iempty")?.textContent, rounds: document.querySelectorAll("#issueScroll .frh").length }));
    // 回のない PR は、見出しの下に「指摘なし」を出さない
    if (none.meta !== "#90 の PR · fix/90" || none.empty !== "まだ指摘はありません" || none.rounds) wrong.push(`指摘のない PR の詳細が違う: ${JSON.stringify(none)}`);
    if (cols === 1) await shoot(page, scene, "none");
    // 指摘のなかった回だけの PR（#739）: 見出しの下に「指摘なし」のバッジ（.wfc）、回の段は「1 回目 · 指摘なし」と時刻だけ。「まだ指摘はありません」は出さない
    if (cols === 1) {
      await page.click("#backBtn");
      await page.waitForSelector(".worksec");
    }
    await page.evaluate(() => {
      window.__badgeLook = (el) => (el ? (({ borderTopStyle, borderTopColor, color, fontSize, lineHeight, borderTopLeftRadius, paddingLeft }) => ({ borderTopStyle, borderTopColor, color, fontSize, lineHeight, borderTopLeftRadius, paddingLeft }))(getComputedStyle(el)) : null);
    });
    const rowLook = await page.evaluate((sel) => window.__badgeLook(document.querySelector(`${sel} .wfc`)), row(f.zero));
    await page.click(row(f.zero));
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl")?.textContent.startsWith(`#${n} `), f.zero);
    await page.waitForTimeout(300);
    const zero = await page.evaluate(() => {
      const root = document.getElementById("issueScroll");
      const meta = root.querySelector(".imeta");
      const tag = meta?.querySelector(".wfc");
      return {
        meta: meta?.textContent ?? null, tag: tag?.textContent ?? null, tagLook: window.__badgeLook(tag),
        empty: root.querySelector(".iempty")?.textContent ?? null,
        rounds: [...root.querySelectorAll(".frh")].map((h) => [...h.querySelectorAll("span")].map((s) => s.textContent).join("")),
        times: [...root.querySelectorAll(".frh .frat")].map((t) => t.textContent),
        items: root.querySelectorAll(".fi, .fls").length,
      };
    });
    if (zero.meta !== `#${f.zeroIssue} の PR · fix/${f.zeroIssue}指摘なし` || zero.tag !== "指摘なし") wrong.push(`指摘のなかった回だけの PR の見出しが違う: ${JSON.stringify([zero.meta, zero.tag])}`);
    if (!rowLook || JSON.stringify(zero.tagLook) !== JSON.stringify(rowLook)) wrong.push(`「指摘なし」の札の形が PR の行の札と違う: ${JSON.stringify([zero.tagLook, rowLook])}`);
    if (zero.empty !== null || JSON.stringify(zero.rounds) !== JSON.stringify(["1 回目· 指摘なし"]) || zero.times.length !== 1 || zero.items) wrong.push(`指摘のなかった回の段が違う: ${JSON.stringify(zero)}`);
    if (cols === 1) await shoot(page, scene, "zero");
    // 閉じる issue のない PR（#793）: PR の番号を issue として読んだ指摘を回ごとに出す。見出しは「PR · <ブランチ> · 指摘 n」
    if (cols === 1) {
      await page.click("#backBtn");
      await page.waitForSelector(".worksec");
    }
    await page.click(row(f.bare.pr));
    await page.waitForFunction((n) => document.querySelector("#issueScroll .ittl")?.textContent.startsWith(`#${n} `), f.bare.pr);
    await page.waitForSelector("#issueScroll .frounds").catch(() => wrong.push("閉じる issue のない PR の詳細に指摘を出さない"));
    await page.waitForTimeout(300);
    const bare = await page.evaluate(() => {
      const root = document.getElementById("issueScroll");
      return {
        meta: root.querySelector(".imeta")?.textContent ?? null,
        rounds: [...root.querySelectorAll(".frh")].map((h) => [...h.querySelectorAll("span")].map((s) => s.textContent).join("")),
        refs: [...root.querySelectorAll(".fi")].map((i) => i.dataset.ref),
      };
    });
    if (bare.meta !== `PR · ${f.bare.branch} · 指摘 ${f.bare.count}`) wrong.push(`閉じる issue のない PR の見出しが違う: ${bare.meta}`);
    if (JSON.stringify(bare.rounds) !== JSON.stringify(f.bare.rounds) || JSON.stringify(bare.refs) !== JSON.stringify(f.bare.refs)) wrong.push(`閉じる issue のない PR の指摘が違う: ${JSON.stringify(bare)}`);
    if (cols === 1) await shoot(page, scene, "bare");
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
}

// PR のマージ先（#734。見本はキャンバスの「PR のマージ先」の Bs1・Bs3（タブ）・Bs4（詳細））。マージ先がデフォルトブランチ以外の PR（non_default_base）の行だけに、
// 2 行目の時間の後ろに「→ <ブランチ名>」のバッジ（--warn の字、--warn-soft の地、等幅、角丸）を出す。イシューの詳細の PR では見出しの下の行の後ろに同じバッジ。
// 1 列（444×970）と 700×800 で、イシューのタブ（base-<明暗>-<幅>-issues）と、#96 のイシューの詳細（-pr）を撮る。just shots base で、これだけを撮れる
for (const scene of baseScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 700, height: 800 }]) job(scene.name, (browser) => baseShot(browser, scene, size));
}
/** バッジの形。--warn の字、--warn-soft の地、等幅、角丸。違えば違う点を返す。 */
function baseLook(got) {
  if (!got) return "札がない";
  const bad = [];
  if (got.color !== got.warn) bad.push(`字が --warn でない（${got.color}）`);
  if (got.bg !== got.warnSoft) bad.push(`地が --warn-soft でない（${got.bg}）`);
  if (!got.mono) bad.push("等幅でない");
  if (!(parseFloat(got.radius) > 0)) bad.push("角丸でない");
  return bad.join("、");
}
async function baseShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  if (await page.locator("#tab-issues").isVisible()) await page.click("#tab-issues");
  await page.waitForSelector(".worksec .wbase").catch(() => wrong.push("マージ先がデフォルトブランチ以外の PR の行に札が付かない"));
  // バッジの字・地・書体・角と、比べる --warn・--warn-soft の計算済みの色
  await page.evaluate(() => {
    window.__baseLook = (el) => {
      const s = getComputedStyle(el);
      const p = document.createElement("span");
      p.style.background = "var(--warn-soft)";
      document.body.append(p);
      const warnSoft = getComputedStyle(p).backgroundColor;
      p.remove();
      return { text: el.textContent, color: s.color, bg: s.backgroundColor, mono: s.fontFamily === window.__mono(), radius: s.borderTopLeftRadius, warn: window.__color("--warn"), warnSoft };
    };
  });
  // バッジは non_default_base のある PR の行にだけ、2 行目の時間の後ろ（時間のない行では 2 行目のどこか。「指摘 n」のバッジより前）に付く。
  // 長いブランチ名も、バッジは行の幅からはみ出さない（「…」に詰める）
  await page.evaluate(() => {
    window.__baseFits = (tag, box) => {
      const t = tag.getBoundingClientRect(), b = box.getBoundingClientRect();
      return t.left >= b.left - 0.5 && t.right <= b.right + 0.5;
    };
  });
  const rows = await page.evaluate(() => [...document.querySelectorAll(".worksec .wopen")].filter((b) => b.querySelector(".wbase")).map((b) => {
    const tag = b.querySelector(".wbase");
    const line = tag.parentElement;
    const time = line.classList.contains("wm") ? [...line.children].find((el) => !el.className && /分|時間|日/.test(el.textContent)) : null;
    return {
      n: b.dataset.issue, ...window.__baseLook(tag),
      afterTime: line.classList.contains("wm") && (time ? tag.previousElementSibling === time : true),
      beforeFindings: !tag.nextElementSibling || tag.nextElementSibling.classList.contains("wfc"),
      fits: window.__baseFits(tag, b),
    };
  }));
  const want = Object.entries(scene.bases).map(([n, b]) => [n, `→ ${b}`]).sort();
  const got = rows.map((r) => [r.n, r.text]).sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`札の付く PR が違う: ${JSON.stringify(got)} / ${JSON.stringify(want)}`);
  for (const r of rows) {
    const bad = baseLook(r);
    if (bad) wrong.push(`#${r.n} の札の形が違う: ${bad}`);
    if (!r.afterTime) wrong.push(`#${r.n} の札が 2 行目の時間の後ろにない`);
    if (!r.fits) wrong.push(`#${r.n} の札が行からはみ出す`);
    if (!r.beforeFindings) wrong.push(`#${r.n} の札の後ろに「指摘 n」の札以外がある`);
  }
  await shoot(page, scene, "issues");
  // イシューの詳細の PR: 見出しの下の行（「#53 の PR · fix/53 · 指摘 8」）の後ろに同じバッジ
  await page.click('.worksec [data-issue="96"]');
  await page.waitForSelector("#issueScroll .frounds").catch(() => wrong.push("#96 のイシューの詳細を出さない"));
  await page.waitForTimeout(300);
  const detail = await page.evaluate(() => {
    const meta = document.querySelector("#issueScroll .imeta");
    const tag = meta?.querySelector(".wbase");
    return { meta: meta?.textContent ?? null, last: !!tag && meta.lastElementChild === tag, tag: tag ? window.__baseLook(tag) : null };
  });
  if (detail.meta !== "#53 の PR · fix/53 · 指摘 8→ release-2.0" || !detail.last) wrong.push(`#96 の詳細の見出しの下の行が違う: ${detail.meta}`);
  const badDetail = baseLook(detail.tag);
  if (badDetail) wrong.push(`#96 の詳細の札の形が違う: ${badDetail}`);
  await shoot(page, scene, "pr");
  // バッジのない PR の詳細には出さない
  if (await page.locator("#backBtn").isVisible()) {
    await page.click("#backBtn");
    await page.waitForSelector(".worksec");
  }
  await page.click('.worksec [data-issue="91"]');
  await page.waitForFunction(() => document.querySelector("#issueScroll .ittl")?.textContent.startsWith("#91 "));
  if (await page.evaluate(() => !!document.querySelector("#issueScroll .imeta .wbase"))) wrong.push("マージ先がデフォルトブランチの PR #91 の詳細に札を出している");
  // 長いブランチ名の PR #98 の詳細でも、バッジは見出しの下の行からはみ出さない
  if (await page.locator("#backBtn").isVisible()) {
    await page.click("#backBtn");
    await page.waitForSelector(".worksec");
  }
  await page.click('.worksec [data-issue="98"]');
  await page.waitForFunction(() => document.querySelector("#issueScroll .ittl")?.textContent.startsWith("#98 "));
  await page.waitForTimeout(300);
  const long = await page.evaluate(() => {
    const meta = document.querySelector("#issueScroll .imeta");
    const tag = meta?.querySelector(".wbase");
    // 見出しの下の行そのものが広がることもあるので、見出し（.ihd）の内容の幅と比べる
    const head = meta.closest(".ihd");
    const s = getComputedStyle(head);
    const h = head.getBoundingClientRect(), t = tag.getBoundingClientRect();
    const fits = t.left >= h.left + parseFloat(s.paddingLeft) - 0.5 && t.right <= h.right - parseFloat(s.paddingRight) + 0.5;
    return { fits, title: tag.title, cut: tag.scrollWidth > tag.clientWidth };
  });
  if (!long) wrong.push("#98 の詳細に札がない");
  else {
    if (!long.fits) wrong.push("#98 の詳細の札が行からはみ出す");
    if (long.title !== `マージ先 ${scene.bases[98]}`) wrong.push(`#98 の札の title が違う: ${long.title}`);
    if (width <= 444 && !long.cut) wrong.push("444px で長いブランチ名を「…」に詰めていない");
  }
  await shoot(page, scene, "pr-long");
  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

/**
 * 質問のカード（#607）が見本（デザインキャンバスの Q1〜Q5）に合っているか。違う点を返す。state はカードの状態の見込み（waiting・choice・chat・withdrawn）。
 * どのカードも: 流れの幅いっぱい、枠線なし、角丸 16px。見出しは「質問 #q12」（13px、太さ 600）。答えを待つカードは薄い茶色（--accent を 7% 混ぜた地）、ほかは --surface-2。
 * 答えを待つカード: 問い、番号付きの選択肢（白い塗り、枠なし、高さ 44px 以上、番号の右で折り返す）、「チャットで答える ↗」（人格のセッションへのリンク、新しいタブ）。
 * 答え済み: 見出しに「・答え済み」、問いは --muted。選んだ選択肢だけを番号付きで（選択肢で答えた）、か「チャットで答えた」と要約（チャットで答えた）。
 * 取り下げ: 見出しに「・取り下げ」、「取り下げ: <理由>」。答え済み・取り下げのカードには選択肢と「チャットで答える」を出さない。
 */
async function questionChecks(page, state, expect) {
  const wrong = [];
  const got = await page.evaluate(() => {
    const c = window.__color;
    const li = document.querySelector('#flow .stream > li.q[data-qid="#q12"]');
    if (!li) return null;
    const st = (el) => (el ? getComputedStyle(el) : null);
    const probe = document.createElement("span");
    // 答えを待つカードの地は、明るい色では --accent を 7%、暗い色では 20% 混ぜる
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    probe.style.color = `color-mix(in srgb, var(--accent) ${dark ? 20 : 7}%, var(--bg))`;
    document.body.appendChild(probe);
    const warm = getComputedStyle(probe).color;
    probe.remove();
    const s = st(li), stream = li.parentElement;
    const bg = s.backgroundColor;
    return {
      bg: bg === warm ? "warm" : bg === c("--surface-2") ? "gray" : bg,
      border: s.borderTopStyle !== "none" && s.borderTopWidth !== "0px",
      radius: s.borderTopLeftRadius,
      full: Math.abs(li.getBoundingClientRect().width - (stream.getBoundingClientRect().width - parseFloat(st(stream).paddingLeft) - parseFloat(st(stream).paddingRight))) < 1,
      head: li.querySelector(".qh")?.textContent ?? null,
      headFont: [st(li.querySelector(".qh")).fontSize, st(li.querySelector(".qh")).fontWeight].join(" "),
      textMuted: st(li.querySelector(".qt")).color === c("--muted"),
      text: li.querySelector(".qt")?.textContent ?? null,
      choices: [...li.querySelectorAll(".qch button")].map((b) => {
        const r = b.getBoundingClientRect(), n = b.querySelector(".n"), t = b.querySelector(".n + span");
        return {
          // 選択肢の塗りは --surface で、カードの地と違う
          text: b.textContent, h: r.height, bg: st(b).backgroundColor === c("--surface") && st(b).backgroundColor !== bg, border: st(b).borderTopStyle !== "none" && st(b).borderTopWidth !== "0px",
          // 番号の右に文を置き、折り返しても文の左端は番号の右のまま
          right: !!(n && t) && t.getBoundingClientRect().left >= n.getBoundingClientRect().right,
          lines: t ? Math.round(t.getBoundingClientRect().height / parseFloat(st(t).lineHeight)) : 0,
        };
      }),
      chat: (() => { const a = li.querySelector(".qf a"); return a ? [a.textContent.trim(), a.getAttribute("href"), a.target, a.getBoundingClientRect().height >= 44] : null; })(),
      ans: li.querySelector(".qans")?.textContent ?? null,
      ansN: li.querySelector(".qans .n")?.textContent ?? null,
      why: li.querySelector(".qwhy")?.textContent ?? null,
      x: !!li.querySelector(".qh .qx"),
      go: !!li.querySelector(".qh .qwd"),
    };
  });
  if (!got) return ["#q12 の札が流れにない"];
  const waiting = state === "waiting";
  // 答えを待つカードだけ、見出しの右端に ✕ を出す（広げた「取り下げる」は出さない）
  if (got.x !== waiting || got.go) wrong.push(waiting ? "答えを待つ札の見出しに ✕ がない" : "答え済み・取り下げの札に ✕ か「取り下げる」がある");
  if (got.bg !== (waiting ? "warm" : "gray")) wrong.push(`札の地が違う: ${got.bg}`);
  if (got.border) wrong.push("札に枠線がある");
  if (got.radius !== "16px") wrong.push(`札の角丸が違う: ${got.radius}`);
  if (!got.full) wrong.push("札が流れの幅いっぱいでない");
  const label = { waiting: "", choice: "・答え済み", chat: "・答え済み", withdrawn: "・取り下げ" }[state];
  if (got.head !== `質問 #q12${label}`) wrong.push(`見出しが違う: ${got.head}`);
  if (got.headFont !== "13px 600") wrong.push(`見出しの字が違う: ${got.headFont}`);
  if (got.text !== expect.text) wrong.push(`問いが違う: ${got.text}`);
  if (got.textMuted === waiting) wrong.push(waiting ? "答えを待つ札の問いが薄い" : "答え済み・取り下げの札の問いが薄くない");
  if (waiting) {
    if (JSON.stringify(got.choices.map((b) => b.text)) !== JSON.stringify(expect.choices.map((t, i) => `${i + 1}.${t}`))) wrong.push(`選択肢が違う: ${JSON.stringify(got.choices.map((b) => b.text))}`);
    for (const [i, b] of got.choices.entries()) {
      if (b.h < 44) wrong.push(`選択肢 ${i + 1} の高さが 44px より低い: ${b.h}`);
      if (!b.bg || b.border) wrong.push(`選択肢 ${i + 1} が、札の地と違う --surface の塗りだけでない`);
      if (!b.right) wrong.push(`選択肢 ${i + 1} の文が番号の右にない`);
    }
    if (!got.choices.some((b) => b.lines >= 2)) wrong.push("長い選択肢が折り返さない");
    if (JSON.stringify(got.chat) !== JSON.stringify(["チャットで答える", expect.url, "_blank", true])) wrong.push(`「チャットで答える ↗」が違う: ${JSON.stringify(got.chat)}`);
  } else {
    if (got.choices.length || got.chat) wrong.push("答え済み・取り下げの札に選択肢か「チャットで答える」がある");
  }
  if (state === "choice" && (got.ans !== `1.${expect.choices[0]}` || got.ansN !== "1.")) wrong.push(`選んだ選択肢の出し方が違う: ${got.ans}`);
  if (state === "chat" && (got.ans !== `チャットで答えた${expect.summary}` || got.ansN !== null)) wrong.push(`チャットで答えた札が違う: ${got.ans}`);
  if (state === "withdrawn" && got.why !== `取り下げ: ${expect.reason}`) wrong.push(`取り下げの理由が違う: ${got.why}`);
  if (state !== "withdrawn" && got.why !== null) wrong.push("取り下げでない札に理由がある");
  return wrong;
}

/**
 * 答えを待つカードの見出しの ✕ と、押して広げた「取り下げる」（#822）が見本（デザインキャンバスの Qx1・Qx2）に合っているか。違う点を返す。armed は広げた所か。
 * ✕: 見出しの行の右端、アイコン 16px（--muted）、押せる広さ 44px。押せる広さの右端はカードの端にそろえる。
 * 「取り下げる」: 高さ 32px、角丸 16px、--surface の地、--crit の字（13px、太さ 600）と 1px の枠。右端は選択肢の右端（カードの内側の端）にそろえる。
 * どちらも見出しの行の高さを変えない（問いの位置が動かない）。
 */
async function dismissChecks(page, id, armed) {
  const wrong = [];
  const got = await page.evaluate(([id, armed]) => {
    const c = window.__color;
    const li = document.querySelector(`#flow .stream > li.q[data-qid="${id}"]`);
    if (!li) return null;
    const qh = li.querySelector(".qh"), x = qh.querySelector(".qx"), go = qh.querySelector(".qwd");
    const choice = li.querySelector(".qch button");
    const right = choice ? choice.getBoundingClientRect().right : li.getBoundingClientRect().right - parseFloat(getComputedStyle(li).paddingRight);
    const b = armed ? go : x;
    if (!b) return { missing: true };
    const s = getComputedStyle(b), r = b.getBoundingClientRect();
    const icon = x?.querySelector("svg")?.getBoundingClientRect();
    const head = qh.querySelector("span").getBoundingClientRect();
    return {
      both: !!x && !!go,
      w: r.width, h: r.height,
      icon: icon ? [icon.width, icon.height] : null,
      edge: armed ? r.right - right : r.right - li.getBoundingClientRect().right,
      color: s.color === c(armed ? "--crit" : "--muted"),
      bg: armed ? s.backgroundColor === c("--surface") : null,
      border: armed ? [s.borderTopWidth, s.borderTopStyle, s.borderTopColor === c("--crit")] : null,
      radius: s.borderTopLeftRadius,
      font: [s.fontSize, s.fontWeight].join(" "),
      text: b.textContent.trim(),
      label: b.getAttribute("aria-label"),
      qhH: qh.getBoundingClientRect().height,
      headH: head.height,
      middle: Math.abs((r.top + r.bottom) / 2 - (head.top + head.bottom) / 2),
    };
  }, [id, armed]);
  if (!got) return [`${id} の札が流れにない`];
  if (got.missing) return [armed ? "✕ を押しても「取り下げる」に広がらない" : "答えを待つ札の見出しに ✕ がない"];
  if (got.both) wrong.push("✕ と「取り下げる」が両方出ている");
  // 見出しの行の高さは字の高さのまま（✕ も「取り下げる」も上下に食い込ませる）
  if (Math.abs(got.qhH - Math.max(got.headH, 15)) > 1) wrong.push(`見出しの行の高さが変わる: ${got.qhH}`);
  if (got.middle > 1.5) wrong.push(`見出しの行の真ん中にない: ${got.middle}`);
  if (Math.abs(got.edge) > 1) wrong.push(armed ? `「取り下げる」の右端が選択肢の右端にそろわない: ${got.edge}` : `✕ の押せる広さの右端が札の端にそろわない: ${got.edge}`);
  if (!got.color) wrong.push(armed ? "「取り下げる」の字が --crit でない" : "✕ が --muted でない");
  if (armed) {
    if (got.text !== "取り下げる") wrong.push(`広げたボタンの文が違う: ${got.text}`);
    if (got.h !== 32) wrong.push(`「取り下げる」の高さが 32px でない: ${got.h}`);
    if (got.radius !== "16px") wrong.push(`「取り下げる」の角丸が 16px でない: ${got.radius}`);
    if (!got.bg) wrong.push("「取り下げる」の地が --surface でない");
    if (JSON.stringify(got.border) !== JSON.stringify(["1px", "solid", true])) wrong.push(`「取り下げる」の枠が --crit の 1px でない: ${JSON.stringify(got.border)}`);
    if (got.font !== "13px 600") wrong.push(`「取り下げる」の字が違う: ${got.font}`);
  } else {
    if (got.w !== 44 || got.h !== 44) wrong.push(`✕ の押せる広さが 44px でない: ${got.w}×${got.h}`);
    if (JSON.stringify(got.icon) !== JSON.stringify([16, 16])) wrong.push(`✕ のアイコンが 16px でない: ${JSON.stringify(got.icon)}`);
    if (got.text !== "") wrong.push(`✕ に文がある: ${got.text}`);
  }
  if (got.label !== `質問 ${id} を取り下げる${armed ? "" : "…"}`) wrong.push(`読み上げ名が違う: ${got.label}`);
  return wrong;
}

/** 流れの項目（段を除く）の data-k の並び。 */
const streamOrder = (page) => page.evaluate(() => [...document.querySelectorAll("#flow .stream > li:not(.sep)")].map((li) => li.dataset.k));

// 人格から利用者への質問のカード（#607）。見本（Q1〜Q5）と同じ 444×970 で、答えを待つカード（questions-<明暗>-444-waiting）、見出しの ✕ を押して「取り下げる」に広げた所（-dismiss。#822）、
// 「チャットで答える」を押してコピーしたことを知らせた所（-chat-copy）、
// 選択肢で答えたカード（-choice）、チャットで答えたカード（-chat）、取り下げたカード（-withdrawn）を撮る。360px は撮らずに確かめる。
// カードの位置（聞いた時刻）、表示中の人格の質問だけを出すこと、daemon.questions_rev が上がったら読み直すこと、聞き直したら位置が動くことも確かめる。just shots questions で、これだけを撮れる
for (const scene of questionsScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 360, height: 800 }]) job(scene.name, (browser) => questionsShot(browser, scene, size));
}
async function questionsShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  // 「チャットで答える」が開く新しいタブは、外へ出ずに閉じる
  await context.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
  const page = await context.newPage();
  const popups = [];
  context.on("page", (p) => { popups.push(p); p.close().catch(() => {}); });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  // クリップボードにコピーしたものを残す（確かめのブラウザでは、本物のクリップボードを読めないことがある）
  await page.addInitScript(() => {
    window.__clip = [];
    // window.__clipFail を立てている間は、コピーを断る
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (t) => (window.__clipFail ? Promise.reject(new Error("denied")) : (window.__clip.push(t), Promise.resolve())) },
    });
  });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 ? (suffix) => shoot(page, scene, suffix) : async () => {};
  const q12 = scene.payloads.questions.find((q) => q.id === "#q12");
  const expect = { text: q12.text, choices: q12.choices, url: "https://claude.ai/code/example" };
  const card = '#flow .stream > li.q[data-qid="#q12"]';
  await page.waitForSelector(card, { timeout: 5000 }).catch(() => wrong.push("答えを待つ質問の札が流れに出ない"));
  await page.waitForTimeout(300);
  const reads = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "list_questions").map((c) => c.input));
  const firstReads = await reads();
  // 人格のページは表示中のリポジトリの全件を読み、インボックスには全リポジトリの答えを待つものだけを読む（#1077-k）
  const kinds = new Set(firstReads.map((i) => JSON.stringify(i)));
  if (kinds.size !== 2 || !kinds.has(JSON.stringify({ repo: "den" })) || !kinds.has(JSON.stringify({ waiting: true }))) wrong.push(`list_questions の読み方が違う: ${JSON.stringify(firstReads)}`);
  // カードは聞いた時刻の位置で、質問した人格（den）の段に置く（前の段は調査担当の会話なので、den の段を出す）。カードの後の調査担当の会話は、調査担当の段を出し直す。
  // 答え済みで流れの範囲より前の #q11 と、ほかの人格の #q13 は出さない
  const order = await streamOrder(page);
  if (JSON.stringify(order) !== JSON.stringify(scene.order)) wrong.push(`流れの並びが違う: ${JSON.stringify(order)}`);
  const seps = await page.evaluate((sel) => {
    const who = (li) => (li?.classList.contains("sep") ? li.querySelector(".bwho")?.textContent ?? "時刻だけ" : null);
    const li = document.querySelector(sel);
    return [who(li?.previousElementSibling), who(document.querySelector('#flow .stream > li[data-k="m20"]')?.previousElementSibling)];
  }, card);
  if (JSON.stringify(seps) !== JSON.stringify(["🦊den", "🦊den/調査担当"])) wrong.push(`札の前と後の会話の段が違う（札は質問した人格の段に入れる）: ${JSON.stringify(seps)}`);
  wrong.push(...(await questionChecks(page, "waiting", expect)));
  wrong.push(...(await dismissChecks(page, "#q12", false)));
  await shot("waiting");

  // 見出しの ✕ を押すと「取り下げる」に広がり、フォーカスが移る。問いの位置は動かない。まだ取り下げない
  const qtTop = () => page.$eval(`${card} .qt`, (el) => el.getBoundingClientRect().top);
  const topBefore = await qtTop();
  await page.click(`${card} .qh .qx`);
  await page.waitForSelector(`${card} .qh .qwd`, { timeout: 3000 }).catch(() => wrong.push("✕ を押しても「取り下げる」に広がらない"));
  await page.waitForTimeout(100);
  wrong.push(...(await dismissChecks(page, "#q12", true)));
  if (!(await page.evaluate(() => document.activeElement?.classList.contains("qwd")))) wrong.push("✕ を押しても、フォーカスが「取り下げる」に移らない");
  if (Math.abs((await qtTop()) - topBefore) > 0.5) wrong.push("✕ を押したら問いの位置が動いた");
  await shot("dismiss");
  // 外を押したら ✕ に戻す（取り下げない）
  await page.click(`${card} .qt`);
  await page.waitForSelector(`${card} .qh .qx`, { timeout: 3000 }).catch(() => wrong.push("外を押しても ✕ に戻らない"));
  if (await page.$(`${card} .qh .qwd`)) wrong.push("外を押しても「取り下げる」が残る");
  if (await page.evaluate(() => window.__calls.some((c) => c.tool === "dismiss_question"))) wrong.push("「取り下げる」を押す前に dismiss_question を呼んだ");

  // 「チャットで答える」は人格のセッションを新しいタブで開き、#q12 と空白をコピーして短く知らせる。
  // 「取り下げる」に広げたまま押しても、✕ に戻す（ほかの押下の処理が受け持つ所でも戻す）
  await page.click(`${card} .qh .qx`);
  await page.waitForSelector(`${card} .qh .qwd`, { timeout: 3000 }).catch(() => {});
  await page.click(`${card} .qf a`);
  await page.waitForSelector(`${card} .qh .qx`, { timeout: 3000 }).catch(() => wrong.push("「取り下げる」に広げたまま「チャットで答える」を押しても ✕ に戻らない"));
  await page.waitForFunction(() => [...document.querySelectorAll(".toast")].some((t) => t.textContent === "#q12 をコピーしました"), null, { timeout: 3000 }).catch(() => wrong.push("「チャットで答える」を押しても、写したことを知らせない"));
  const clip = await page.evaluate(() => window.__clip);
  if (JSON.stringify(clip) !== JSON.stringify(["#q12 "])) wrong.push(`クリップボードに写したものが違う: ${JSON.stringify(clip)}`);
  await page.waitForTimeout(300);
  if (!popups.length) wrong.push("「チャットで答える」を押しても、セッションを開かない");
  await shot("chat-copy");
  await page.waitForFunction(() => !document.querySelector(".toast"), null, { timeout: 8000 });
  // コピーできなかったら、コピーできなかったことを知らせる（リンクはそのまま開く）
  const opened = popups.length;
  await page.evaluate(() => { window.__clipFail = true; });
  await page.click(`${card} .qf a`);
  await page.waitForFunction(() => [...document.querySelectorAll(".toast")].some((t) => t.textContent === "#q12 をコピーできませんでした"), null, { timeout: 3000 }).catch(() => wrong.push("クリップボードに写せなくても、知らせない"));
  await page.waitForTimeout(300);
  if (popups.length === opened) wrong.push("クリップボードに写せないと、セッションを開かない");
  await page.evaluate(() => { window.__clipFail = false; });
  await page.waitForFunction(() => !document.querySelector(".toast"), null, { timeout: 8000 });

  // den とのつながりが切れている間（つなぎ直している間）は、選択肢を押せない形にする。つながったら戻す
  await page.evaluate(() => window.__sseDrop());
  await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} :is(.qch button, .qh .qx)`)].every((b) => b.getAttribute("aria-disabled") === "true"), card, { timeout: 900 }).catch(() => wrong.push("den とのつながりが切れている間に、選択肢か ✕ が押せる"));
  // 押せない ✕ を押しても広げない（すぐつなぎ直すので、押せない形のうちに押して、描き直しを待って確かめる）
  const armedOff = await page.evaluate(async (sel) => {
    const x = document.querySelector(`${sel} .qh .qx`);
    if (!x || x.getAttribute("aria-disabled") !== "true") return null;
    x.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return !!document.querySelector(`${sel} .qh .qwd`);
  }, card);
  if (armedOff) wrong.push("den とのつながりが切れている間に ✕ を押すと「取り下げる」に広がる");
  await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} :is(.qch button, .qh .qx)`)].every((b) => !b.hasAttribute("aria-disabled")), card, { timeout: 5000 }).catch(() => wrong.push("つなぎ直しても、選択肢と ✕ が押せる形に戻らない"));

  // 答える前に読み始めた list_questions（答えを待つままの古い結果）は、答えた後に返ってもカードを待ちに戻さない
  const readsBefore = (await reads()).length;
  // 答えのレスポンスは、変化の通知（リビジョンが上がる）より先に届く
  await page.evaluate(() => { window.__questionsHold = true; window.__answerQuiet = true; window.__setQuestion("#q12", {}); });
  await page.waitForFunction((n) => window.__calls.filter((c) => c.tool === "list_questions").length > n, readsBefore, { timeout: 3000 }).catch(() => wrong.push("daemon.questions_rev が上がっても質問を読み直さない"));
  // 選択肢を押すと、すぐ answer_question で答える。レスポンスを待つ間は、選択肢を押せない形にする
  await page.evaluate(() => { window.__answerHold = true; });
  await page.click(`${card} .qch button:nth-child(1)`);
  await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} .qch button`)].every((b) => b.getAttribute("aria-disabled") === "true"), card, { timeout: 3000 }).catch(() => wrong.push("答えを送っている間に、選択肢が押せない形にならない"));
  await page.click(`${card} .qch button:nth-child(2)`, { force: true });
  const answers = await page.evaluate(() => window.__calls.filter((c) => c.tool === "answer_question").map((c) => c.input));
  if (JSON.stringify(answers) !== JSON.stringify([{ id: "#q12", choice: 1 }])) wrong.push(`answer_question の呼び方が違う（送っている間に押した選択肢も送る？）: ${JSON.stringify(answers)}`);
  await page.evaluate(() => { window.__answerHold = false; window.__answerRelease(); });
  await page.waitForSelector(`${card}.done`, { timeout: 3000 }).catch(() => wrong.push("選択肢で答えても、札が答え済みにならない"));
  await page.evaluate(() => { window.__questionsHold = false; window.__questionsRelease(); });
  await page.waitForTimeout(300);
  if (!(await page.$(`${card}.done`))) wrong.push("答える前に読み始めた古い結果で、札が待ちに戻った");
  // 遅れていた変化の通知が届く
  await page.evaluate(() => { window.__answerQuiet = false; window.__setQuestion("#q12", {}); });
  await page.waitForTimeout(300);
  wrong.push(...(await questionChecks(page, "choice", expect)));
  // 答えてもカードの位置は動かない
  if (JSON.stringify(await streamOrder(page)) !== JSON.stringify(scene.order)) wrong.push("答えたら札の位置が動いた");
  await shot("choice");

  // 人格がチャットで答えをもらって答え済みにした（record_answer）。daemon.questions_rev が上がったら読み直す
  const summary = "ダークでは少し明るくして、ライトは今のまま";
  await page.evaluate((text) => window.__setQuestion("#q12", { answer: { choice: null, text } }), summary);
  await page.waitForFunction((sel) => document.querySelector(`${sel} .qans`)?.textContent.startsWith("チャットで答えた"), card, { timeout: 3000 }).catch(() => wrong.push("daemon.questions_rev が上がっても質問を読み直さない"));
  await page.waitForTimeout(300);
  wrong.push(...(await questionChecks(page, "chat", { ...expect, summary })));
  await shot("chat");

  // 人格が取り下げた（withdraw_question）
  const reason = "メインと決めたため";
  await page.evaluate((why) => window.__setQuestion("#q12", { state: "withdrawn", answer: null, answered_at: null, reason: why }), reason);
  await page.waitForFunction((sel) => !!document.querySelector(`${sel} .qwhy`), card, { timeout: 3000 }).catch(() => wrong.push("取り下げた札にならない"));
  await page.waitForTimeout(300);
  wrong.push(...(await questionChecks(page, "withdrawn", { ...expect, reason })));
  await shot("withdrawn");

  // 聞き直したら（asked_at が今に変わったら）、流れの新しい位置（一番下）に移る
  await page.evaluate(() => window.__setQuestion("#q12", { state: "waiting", reason: null, asked_at: Date.now() }));
  const moved = [...scene.order.filter((k) => k !== "q12"), "q12"];
  await page.waitForFunction((want) => JSON.stringify([...document.querySelectorAll("#flow .stream > li:not(.sep)")].map((li) => li.dataset.k)) === want, JSON.stringify(moved), { timeout: 3000 })
    .catch(async () => wrong.push(`聞き直した札が新しい位置に移らない: ${JSON.stringify(await streamOrder(page))}`));

  // ✕ を押して広げた「取り下げる」を押すと、dismiss_question で取り下げる。レスポンスを待つ間は、「取り下げる」と選択肢を押せない形にする
  await page.evaluate(() => { window.__dismissHold = true; });
  await page.click(`${card} .qh .qx`);
  await page.click(`${card} .qh .qwd`);
  await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} :is(.qch button, .qh .qwd)`)].every((b) => b.getAttribute("aria-disabled") === "true"), card, { timeout: 3000 }).catch(() => wrong.push("取り下げを送っている間に、「取り下げる」か選択肢が押せる"));
  await page.click(`${card} .qh .qwd`, { force: true }).catch(() => {});
  const dismissed = await page.evaluate(() => window.__calls.filter((c) => c.tool === "dismiss_question").map((c) => c.input));
  if (JSON.stringify(dismissed) !== JSON.stringify([{ id: "#q12" }])) wrong.push(`dismiss_question の呼び方が違う（送っている間に押しても送る？）: ${JSON.stringify(dismissed)}`);
  await page.evaluate(() => { window.__dismissHold = false; window.__dismissRelease(); });
  await page.waitForSelector(`${card}.done .qwhy`, { timeout: 3000 }).catch(() => wrong.push("「取り下げる」を押しても、札が取り下げにならない"));
  await page.waitForTimeout(300);
  wrong.push(...(await questionChecks(page, "withdrawn", { ...expect, reason: "利用者が取り下げた" })));

  // 流れの範囲より前に聞いた、答えを待つ質問（#q10）は出す。選択肢で答えても、出していたカードは答え済みとして残す
  const old = "#flow .stream > li.q[data-qid=\"#q10\"]";
  await page.evaluate(() => {
    const at = Date.now() - 3 * 60 * 60_000;
    window.__addQuestion({ id: "#q10", persona: "den", text: "前に聞いた質問", choices: ["はい", "いいえ"], state: "waiting", answer: null, reason: null, created_at: at, asked_at: at, updated_at: at, answered_at: null });
  });
  await page.waitForSelector(old, { timeout: 3000 }).catch(() => wrong.push("範囲より前の答えを待つ質問の札が出ない"));
  await page.click(`${old} .qch button:nth-child(1)`).catch(() => {});
  await page.waitForTimeout(500);
  if (!(await page.$(`${old}.done .qans`))) wrong.push("範囲より前の札に選択肢で答えたら、札が消えた（答え済みとして残さない）");

  // 上を読んでいる間に来た答えを待つ質問は、「新しい記録 n」に数える（流れが短いので、ウィンドウを低くしてスクロールさせる）
  await page.setViewportSize({ width, height: 420 });
  await page.waitForTimeout(300);
  await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const at = Date.now();
    window.__addQuestion({ id: "#q14", persona: "den", text: "新しい質問", choices: ["はい"], state: "waiting", answer: null, reason: null, created_at: at, asked_at: at, updated_at: at, answered_at: null });
  });
  await page.waitForFunction(() => document.querySelector(".freshpill .tn")?.textContent === "1", null, { timeout: 3000 })
    .catch(async () => wrong.push(`上を読んでいる間に来た答えを待つ質問を、新着の件数に数えない: ${await page.$eval(".freshpill", (el) => el.textContent).catch(() => "札なし")}`));

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

// 人格が勧める選択肢の付いた質問のカード（#621）。見本（デザインキャンバスの Rec2）と同じ 444×970 で、勧める選択肢のある答えを待つカード（questions-recommend-<明暗>-444-waiting）と、
// 聞き直しで勧める選択肢を付け替えた所（-moved）を撮る。360px は撮らずに確かめる。just shots questions-recommend で、これだけを撮れる
for (const scene of recommendScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 360, height: 800 }]) job(scene.name, (browser) => recommendShot(browser, scene, size));
}

/**
 * カードの勧める選択肢の出し方が見本（Rec2）に合っているか。違う点を返す。rec は勧める選択肢の番号（なければ null）。
 * 勧める選択肢だけ: --accent の 1.5px の枠（内側の影）、文の上に「おすすめ」（12px、太さ 600、--accent。読み上げない）、読み上げ名は「<番号>. <文>（おすすめ）」。
 * ほかの選択肢は今のまま（枠なし、「おすすめ」なし、読み上げ名を付けない）。
 */
async function recommendChecks(page, id, rec) {
  const got = await page.evaluate((qid) => {
    const c = window.__color;
    const li = document.querySelector(`#flow .stream > li.q[data-qid="${qid}"]`);
    if (!li) return null;
    return [...li.querySelectorAll(".qch button")].map((b) => {
      const s = getComputedStyle(b), cap = b.querySelector(".cap"), t = b.querySelector(".n + span");
      const cs = cap ? getComputedStyle(cap) : null;
      return {
        shadow: s.boxShadow,
        cap: cap ? [cap.textContent, cs.fontSize, cs.fontWeight, cs.color === c("--accent"), cs.display, cap.getAttribute("aria-hidden")] : null,
        // 「おすすめ」は文の上（文の最初の行より上）にある
        above: cap && t ? (() => {
          const node = [...t.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
          if (!node) return false;
          const r = document.createRange();
          r.selectNodeContents(node);
          return cap.getBoundingClientRect().bottom <= r.getClientRects()[0].top + 1;
        })() : null,
        label: b.getAttribute("aria-label"),
        text: t ? [...t.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("") : null,
        accent: c("--accent"),
      };
    });
  }, id);
  if (!got) return [`${id} の札が流れにない`];
  const wrong = [];
  for (const [i, b] of got.entries()) {
    const n = i + 1;
    if (n === rec) {
      if (!/inset/.test(b.shadow) || !b.shadow.includes(b.accent) || !/1\.5px/.test(b.shadow)) wrong.push(`${id} の勧める選択肢 ${n} の枠が --accent の 1.5px でない: ${b.shadow}`);
      if (JSON.stringify(b.cap) !== JSON.stringify(["おすすめ", "12px", "600", true, "block", "true"])) wrong.push(`${id} の「おすすめ」の出し方が違う: ${JSON.stringify(b.cap)}`);
      if (!b.above) wrong.push(`${id} の「おすすめ」が文の上にない`);
      if (b.label !== `${n}. ${b.text}（おすすめ）`) wrong.push(`${id} の勧める選択肢の読み上げ名が違う: ${b.label}`);
    } else {
      if (b.shadow !== "none") wrong.push(`${id} の選択肢 ${n} に枠がある: ${b.shadow}`);
      if (b.cap || b.label !== null) wrong.push(`${id} の勧めない選択肢 ${n} に「おすすめ」か読み上げ名がある`);
    }
  }
  return wrong;
}

async function recommendShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 ? (suffix) => shoot(page, scene, suffix) : async () => {};
  const card = '#flow .stream > li.q[data-qid="#q12"]';
  await page.waitForSelector(card, { timeout: 5000 }).catch(() => wrong.push("答えを待つ質問の札が流れに出ない"));
  await page.waitForTimeout(300);
  const order = await streamOrder(page);
  if (JSON.stringify(order) !== JSON.stringify(scene.order)) wrong.push(`流れの並びが違う: ${JSON.stringify(order)}`);
  // カードの形は今のまま（勧める選択肢の文も、番号の右で折り返す）
  const q12 = scene.payloads.questions.find((q) => q.id === "#q12");
  const base = await questionChecks(page, "waiting", { text: q12.text, choices: q12.choices, url: "https://claude.ai/code/example" });
  // 勧める選択肢の文には「おすすめ」が前に付くので、文の比べ方だけ見本どおりに読み替える
  wrong.push(...base.filter((w) => !w.startsWith("選択肢が違う")));
  const texts = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .qch button`)].map((b) => b.textContent), card);
  const want = q12.choices.map((t, i) => `${i + 1}.${i + 1 === q12.recommend ? "おすすめ" : ""}${t}`);
  if (JSON.stringify(texts) !== JSON.stringify(want)) wrong.push(`選択肢が違う: ${JSON.stringify(texts)}`);
  wrong.push(...(await recommendChecks(page, "#q12", 2)));
  // 勧める選択肢のない質問は今の見た目のまま
  wrong.push(...(await recommendChecks(page, "#q14", null)));
  // 答え済みのカードは、勧める選択肢があっても今の見た目のまま（「おすすめ」を出さない）
  const done = await page.evaluate(() => {
    const li = document.querySelector('#flow .stream > li.q[data-qid="#q11"]');
    return li ? [li.classList.contains("done"), !!li.querySelector(".cap, .rec"), li.querySelector(".qans")?.textContent ?? null] : null;
  });
  if (JSON.stringify(done) !== JSON.stringify([true, false, "2.いいえ"])) wrong.push(`答え済みの札が違う（「おすすめ」を出さない）: ${JSON.stringify(done)}`);
  await shot("waiting");

  // 聞き直しで付け替えたら、枠と「おすすめ」も移る。外したら、どの選択肢にも出さない
  await page.evaluate(() => window.__setQuestion("#q12", { recommend: 3, asked_at: Date.now() }));
  await page.waitForFunction((sel) => document.querySelector(`${sel} .qch button:nth-child(3).rec`), card, { timeout: 3000 }).catch(() => wrong.push("聞き直しで付け替えても、勧める選択肢が移らない"));
  await page.waitForTimeout(300);
  wrong.push(...(await recommendChecks(page, "#q12", 3)));
  await shot("moved");
  await page.evaluate(() => window.__setQuestion("#q12", { recommend: null }));
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .rec`), card, { timeout: 3000 }).catch(() => wrong.push("勧める選択肢を外しても、枠が残る"));
  wrong.push(...(await recommendChecks(page, "#q12", null)));

  // 取り下げたカードにも出さない
  await page.evaluate(() => window.__setQuestion("#q12", { recommend: 2, state: "withdrawn", reason: "要らなくなった" }));
  await page.waitForFunction((sel) => document.querySelector(`${sel}.done .qwhy`), card, { timeout: 3000 }).catch(() => wrong.push("取り下げた札にならない"));
  if (await page.$(`${card} .cap, ${card} .rec`)) wrong.push("取り下げた札に「おすすめ」がある");

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

/**
 * 連絡のカード（sel）を、指で横に払う（dx は CSS の px。右なら正）。pointerType が touch の押下を送り、少しずつ動かして離す。
 * mouse なら、マウスで横になぞる（払いとみなさない）。
 */
async function swipeCard(page, sel, dx, pointerType = "touch") {
  if (pointerType === "mouse") {
    const box = await page.locator(sel).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + i * 0.5);
    await page.mouse.up();
    return;
  }
  await page.evaluate(async ({ sel, dx }) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const send = (type, cx, cy) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: cx, clientY: cy }));
    send("pointerdown", x, y);
    for (let i = 1; i <= 8; i++) {
      send("pointermove", x + (dx * i) / 8, y + i * 0.5);
      await new Promise((res) => requestAnimationFrame(res));
    }
    send("pointerup", x + dx, y + 4);
  }, { sel, dx });
}

/** 質問・承認・連絡のカード（sel）の見出しと中身。 */
const cardLook = (page, sel) =>
  page.evaluate((sel) => {
    const li = document.querySelector(sel);
    if (!li) return null;
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    return {
      head: text(li.querySelector(".qh > span")),
      choices: li.querySelectorAll(".qch button").length,
      ok: li.querySelector(".qf .ok")?.getAttribute("aria-label") ?? null,
      chat: !!li.querySelector(".qf [data-q-chat]"),
      x: li.querySelector(".qh .qx")?.getAttribute("aria-label") ?? null,
      ans: text(li.querySelector(".qans")),
      why: text(li.querySelector(".qwhy")),
      done: li.classList.contains("done"),
    };
  }, sel);

// 承認と連絡のカード（#1069・#1070）。人格のログに、答えを待つ承認・連絡と答え済みの承認が並んだ所（questions-kinds-<明暗>-444-waiting）と、
// 承認して連絡を払って片付けた後（-done）を撮る。大きな画面（1440×960。ペインを並べる）は撮らずに、連絡にボタンがなく払って片付けられるかを確かめる。
// just shots questions-kinds で、これだけを撮れる
for (const scene of kindsScenes) {
  for (const size of [{ width: 444, height: 970 }, { ...LARGE_SCREEN, wide: true }]) job(scene.name, (browser) => kindsShot(browser, scene, size));
}

async function kindsShot(browser, scene, { width, height, wide = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light", ...(wide ? { screen: LARGE_SCREEN, hasTouch: false } : {}) });
  await context.addInitScript(colorHelper);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 ? (suffix) => shoot(page, scene, suffix) : async () => {};
  const card = (id) => `#flow .stream > li.q[data-qid="${id}"]`;
  await page.waitForSelector(card("#q16"), { timeout: 5000 }).catch(() => wrong.push("連絡の札が流れに出ない"));
  await page.waitForTimeout(300);
  const order = await streamOrder(page);
  if (JSON.stringify(order) !== JSON.stringify(scene.order)) wrong.push(`流れの並びが違う: ${JSON.stringify(order)}`);
  // 承認は右下の幅の広い「承認」と左の「チャットで答える」、連絡は文だけ（番号も ✕ もボタンも出さない）
  const want = {
    "#q12": { head: "質問 #q12", choices: 3, ok: null, chat: true, x: "質問 #q12 を取り下げる…", ans: null, why: null, done: false },
    "#q15": { head: "承認 #q15", choices: 0, ok: "承認 #q15 を承認する", chat: true, x: "承認 #q15 を取り下げる…", ans: null, why: null, done: false },
    "#q16": { head: "連絡", choices: 0, ok: null, chat: false, x: null, ans: null, why: null, done: false },
    "#q17": { head: "承認 #q17・承認済み", choices: 0, ok: null, chat: false, x: null, ans: "承認", why: null, done: true },
    // 人格が取り下げた連絡は「・取り下げ」と理由（「・片付け済み」は利用者が片付けたときだけ）
    "#q18": { head: "連絡・取り下げ", choices: 0, ok: null, chat: false, x: null, ans: null, why: "取り下げ: CI が空いて結果が出た", done: true },
  };
  for (const [id, w] of Object.entries(want)) {
    const got = await cardLook(page, card(id));
    if (JSON.stringify(got) !== JSON.stringify(w)) wrong.push(`${id} の札が違う: ${JSON.stringify(got)}`);
  }
  // 地の色。質問は --q-wait、承認は --q-ok、連絡は --q-note。「承認」は --split の地
  const colors = await page.evaluate((ids) => {
    const bg = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).backgroundColor : null; };
    return {
      q: bg(ids[0]) === window.__color("--q-wait"), ok: bg(ids[1]) === window.__color("--q-ok"), note: bg(ids[2]) === window.__color("--q-note"),
      btn: bg(`${ids[1]} .qf .ok`) === window.__color("--split"),
      // 承認の「承認」は右、「チャットで答える」は左
      side: (() => { const f = document.querySelector(`${ids[1]} .qf`); const a = f?.querySelector("[data-q-chat]"), b = f?.querySelector(".ok"); return !!a && !!b && a.getBoundingClientRect().right < b.getBoundingClientRect().left; })(),
    };
  }, [card("#q12"), card("#q15"), card("#q16")]);
  if (Object.values(colors).some((v) => !v)) wrong.push(`札の色か置き方が違う: ${JSON.stringify(colors)}`);
  await shot("waiting");

  // 「承認」を押すと answer_question を choice 1 で呼び、承認済みになる
  await page.click(`${card("#q15")} .qf .ok`);
  await page.waitForSelector(`${card("#q15")}.done`, { timeout: 3000 }).catch(() => wrong.push("承認しても承認済みの札にならない"));
  // 連絡を右へ払うと dismiss_question を呼んで片付け済みになる（理由は出さない）。人格は移らない
  await page.locator(card("#q16")).scrollIntoViewIfNeeded();
  // 連絡のカードには、広い画面でも狭い画面でも、乗ってもボタンを出さない（払って片付ける。#1084）
  await page.hover(card("#q16"));
  const btns = await page.evaluate((sel) => document.querySelectorAll(`${sel} button`).length, card("#q16"));
  if (btns) wrong.push(`連絡のカードにボタンが ${btns} 個ある`);
  await moveAway(page);
  // 片付け済みに描き直すまで、払ったカードは隠したまま（元の色で戻って見せない）
  await page.evaluate((sel) => {
    const li = document.querySelector(sel);
    window.__doneShown = null;
    new MutationObserver(() => { if (window.__doneShown === null && li.classList.contains("done")) window.__doneShown = li.style.opacity; }).observe(li, { attributes: true, attributeFilter: ["class"] });
  }, card("#q16"));
  await swipeCard(page, card("#q16"), width * 0.6);
  await page.waitForSelector(`${card("#q16")}.done`, { timeout: 3000 }).catch(() => wrong.push("払っても片付け済みの札にならない"));
  await page.waitForTimeout(400);
  if (new URL(page.url()).pathname !== `/p/${encodeURIComponent(scene.scope)}`) wrong.push(`連絡を払ったら人格を移った: ${page.url()}`);
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "answer_question" || c.tool === "dismiss_question").map((c) => [c.tool, c.input]));
  if (JSON.stringify(calls) !== JSON.stringify([["answer_question", { id: "#q15", choice: 1 }], ["dismiss_question", { id: "#q16" }]])) wrong.push(`呼び方が違う: ${JSON.stringify(calls)}`);
  const a15 = await cardLook(page, card("#q15")), a16 = await cardLook(page, card("#q16"));
  if (a15?.head !== "承認 #q15・承認済み" || a15?.ans !== "承認") wrong.push(`承認済みの札が違う: ${JSON.stringify(a15)}`);
  if (a16?.head !== "連絡・片付け済み" || a16?.why !== null) wrong.push(`片付け済みの札が違う: ${JSON.stringify(a16)}`);
  const moved = await page.evaluate((sel) => document.querySelector(sel)?.style.transform ?? null, card("#q16"));
  if (moved) wrong.push(`片付けた札がずれたまま: ${moved}`);
  const hidden = await page.evaluate(() => window.__doneShown);
  if (hidden !== "0") wrong.push(`片付け済みに描き直す前に、払った札を元に戻した: ${hidden}`);
  await shot("done");

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

// インボックス（#1070）。見本（Ib1〜Ib3）と同じ 444×970 で、ドロワーの行（inbox-<明暗>-444-drawer）、インボックスの画面（inbox-<明暗>-444）、
// ✕・「承認」・払いで 3 枚とも片付けた後（-empty）を撮る。大きな画面（1440×960。ドロワーを並べ、「☰」はない）でも撮る（連絡のカードにボタンがない。#1084）。
// 360px は撮らずに確かめる。just shots inbox で、これだけを撮れる
for (const scene of inboxScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 360, height: 800 }, { ...LARGE_SCREEN, wide: true }]) job(scene.name, (browser) => inboxShot(browser, scene, size));
}

async function inboxShot(browser, scene, { width, height, wide = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light", ...(wide ? { screen: LARGE_SCREEN, hasTouch: false } : {}) });
  await context.addInitScript(colorHelper);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#bhead .bpn");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 || wide ? (suffix) => shoot(page, scene, suffix) : async () => {};
  // 数のバッジ。並べた幅では「☰」がないので、ドロワーのインボックスの行で見る
  const badgeSel = wide ? "#dinbox .ibadge" : "#drawerBtn .ibadge";
  // 「☰」の右上に、インボックスの数のバッジ（答えを待つ 3 枚）。返事待ちの点は付けない
  const menu = () => page.evaluate(() => {
    const b = document.getElementById("drawerBtn");
    const badge = b?.querySelector(".ibadge");
    return b ? { badge: badge?.textContent ?? null, label: b.getAttribute("aria-label"), dot: !!b.querySelector(".await-dot"), look: badge ? getComputedStyle(badge).backgroundColor === window.__color("--accent") : null } : null;
  });
  await page.waitForFunction((sel) => document.querySelector(sel)?.textContent === "3", badgeSel, { timeout: 5000 }).catch(() => {});
  if (!wide) {
    const m = await menu();
    if (m?.badge !== "3" || !m.look || m.dot || !m.label.includes("インボックス 3 件")) wrong.push(`「☰」のバッジが違う: ${JSON.stringify(m)}`);
  }

  // ドロワーの上の行は ホーム → インボックス（数のバッジ）→ レポート。返事待ちの行は承認を待つ polar も含む
  wrong.push(...(await openDrawer(page)));
  await page.waitForTimeout(300);
  const d = await page.evaluate(() => ({
    top: [...document.querySelectorAll("#dlist .dhome .hrow .id")].map((e) => e.textContent),
    badge: document.querySelector("#dinbox .ibadge")?.textContent ?? null,
    wait: [...document.querySelectorAll("#dlist .row[data-go]")].filter((r) => r.querySelector(".sub.await")).map((r) => r.dataset.go),
  }));
  if (d.top.slice(0, 3).join() !== "ホーム,インボックス,レポート") wrong.push(`ドロワーの上の行が違う: ${JSON.stringify(d.top)}`);
  if (d.badge !== "3") wrong.push(`ドロワーのインボックスの数が違う: ${d.badge}`);
  for (const id of ["polar", "den--バグ"]) if (!d.wait.includes(id)) wrong.push(`返事待ちの行に ${id} がない: ${JSON.stringify(d.wait)}`);
  await shot("drawer");

  // インボックスを開く。種類を混ぜて新しい順に、人格と時刻の段の下にカード
  await page.click("#inboxRow");
  await page.waitForSelector("#inbox #ibStream > li.q", { timeout: 5000 }).catch(() => wrong.push("インボックスの画面が開かない"));
  await page.waitForTimeout(300);
  const list = () => page.evaluate(() => [...document.querySelectorAll("#ibStream > li.q")].map((li) => {
    let sep = li.previousElementSibling;
    while (sep && !sep.classList.contains("sep")) sep = sep.previousElementSibling;
    return [li.dataset.qid, sep?.querySelector(".bwho")?.textContent.replace(/\s+/g, "") ?? null];
  }));
  const got = await list();
  const wantList = [["#q35", "🔌api"], ["#q34", "🐧polar"], ["#q33", "🦊den/バグ"]];
  if (JSON.stringify(got) !== JSON.stringify(wantList)) wrong.push(`インボックスの並びが違う: ${JSON.stringify(got)}`);
  // 全リポジトリの質問は、答えを待つものだけを読む（答え済み・取り下げを含めて全リポジトリを読むことはない。#1077-k）
  const reads = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_questions").map((c) => c.input));
  if (!reads.some((i) => i.waiting === true) || reads.some((i) => i.repo === undefined && !i.waiting)) wrong.push(`list_questions の読み方が違う: ${JSON.stringify(reads)}`);
  const head = await page.evaluate(() => ({ title: document.querySelector("#inboxHead h1")?.textContent.trim(), cur: document.querySelector("#dinbox li")?.classList.contains("cur"), url: location.pathname }));
  if (head.title !== "インボックス" || !head.cur) wrong.push(`インボックスのバーかドロワーの行が違う: ${JSON.stringify(head)}`);
  const card = (id) => `#ibStream > li.q[data-qid="${id}"]`;
  // 連絡のカードには、どの幅でも、乗ってもボタンを出さない（払って片付ける。#1084）
  await page.hover(card("#q35"));
  const btns = await page.evaluate((sel) => document.querySelectorAll(`${sel} button`).length, card("#q35"));
  if (btns) wrong.push(`連絡のカードにボタンが ${btns} 個ある`);
  await shot();

  const gone = (id, what) => page.waitForFunction((sel) => !document.querySelector(sel), card(id), { timeout: 3000 }).catch(() => wrong.push(`${what}しても、インボックスから消えない`));
  const badgeIs = async (n) => {
    await page.waitForFunction(({ sel, n }) => (document.querySelector(sel)?.textContent ?? null) === n, { sel: badgeSel, n }, { timeout: 3000 }).catch(async () => wrong.push(`インボックスの数が ${n} にならない: ${JSON.stringify(wide ? await page.evaluate((s) => document.querySelector(s)?.textContent ?? null, badgeSel) : await menu())}`));
  };
  // 質問の ✕ を押すと「取り下げる」に広がり、押すと取り下げてインボックスから消える
  await page.click(`${card("#q33")} .qh .qx`);
  await page.click(`${card("#q33")} .qh .qwd`);
  await gone("#q33", "取り下げ");
  await badgeIs("2");
  // 承認の「承認」を押すと承認してインボックスから消える
  await page.click(`${card("#q34")} .qf .ok`);
  await gone("#q34", "承認");
  await badgeIs("1");
  // 連絡は、マウスで横になぞっても片付けない（文を選ぶ）。指で届かないところで離すと戻る。左へ払うと片付けてインボックスから消える
  await swipeCard(page, card("#q35"), -width * 0.6, "mouse");
  await page.waitForTimeout(300);
  if (!(await page.$(card("#q35")))) wrong.push("マウスで横になぞったら、連絡を片付けた");
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await swipeCard(page, card("#q35"), 40);
  await page.waitForTimeout(300);
  const back = await page.evaluate((sel) => document.querySelector(sel)?.style.transform ?? "gone", card("#q35"));
  if (back !== "") wrong.push(`少し払っただけで戻らない: ${back}`);
  // 最後のカードを片付けた後は、読み直している間も「読み込んでいます…」を挟まず、空の一言を出す
  await page.evaluate(() => {
    window.__ibLoading = false;
    new MutationObserver(() => { if (document.getElementById("inbox")?.textContent.includes("読み込んでいます")) window.__ibLoading = true; }).observe(document.getElementById("view"), { subtree: true, childList: true, characterData: true });
  });
  await swipeCard(page, card("#q35"), -width * 0.6);
  await gone("#q35", "払って片付け");
  await badgeIs(null);
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "answer_question" || c.tool === "dismiss_question").map((c) => [c.tool, c.input]));
  const wantCalls = [["dismiss_question", { id: "#q33" }], ["answer_question", { id: "#q34", choice: 1 }], ["dismiss_question", { id: "#q35" }]];
  if (JSON.stringify(calls) !== JSON.stringify(wantCalls)) wrong.push(`呼び方が違う: ${JSON.stringify(calls)}`);
  const empty = await page.evaluate(() => document.getElementById("ibEmpty")?.textContent ?? null);
  if (empty !== "答えを待つ質問・承認・連絡はありません") wrong.push(`空のときの一言が違う: ${empty}`);
  if (await page.evaluate(() => window.__ibLoading)) wrong.push("最後のカードを片付けた後に「読み込んでいます…」が出た");
  // 見出しはホームの見出しと同じ太さ（600）
  const weight = await page.evaluate(() => getComputedStyle(document.querySelector("#inboxHead h1")).fontWeight);
  if (weight !== "600") wrong.push(`見出しの太さが違う: ${weight}`);
  await shot("empty");
  // 戻るでインボックスを閉じ、人格のログに戻る
  await page.goBack();
  await page.waitForSelector("#inbox", { state: "detached", timeout: 3000 }).catch(() => wrong.push("戻るでインボックスを閉じない"));

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

// 詳細の Bash のコマンドの解説とコピー（#481）。見本（Ex5・Ex6）と同じ 444×970 で、詳細を開いた所（explain-<明暗>-444-detail）と、
// コピーした直後（-copied）を撮る。360px は撮らずに確かめる。just shots explain で、これだけを撮れる
for (const scene of explainScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 360, height: 800 }]) job(scene.name, (browser) => explainShot(browser, scene, size));
}

// サブエージェントの記録（#811）。人格のログ（subagent-360-log）と、結果の要約の行を押して開いた詳細（subagent-360-detail）を 360px の明るい画面で撮る。
// 見本はキャンバスのサブエージェントの段の Sa1・Sa2。行頭のマーク、結果の要約の行の文、詳細の見出しのマークと下の段と本文のフィールドを確かめる
for (const scene of subagentScenes) job(scene.name, (browser) => subagentShot(browser, scene, { width: 360, height: 800 }));
async function subagentShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.waitForSelector("#flow .stream > li");
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const s = scene.subagent;
  // 人格のログ: サブエージェントの行だけ、行頭（タグのアイコンの前）にマーク。結果の要約の行は「サブエージェントが返した: <要約>」を 1 行で
  const log = await page.evaluate(() => [...document.querySelectorAll("#flow [data-zoom]")].map((row) => {
    const mark = row.querySelector(":scope > .submark");
    const ics = row.querySelector(":scope > .ics");
    const evt = row.querySelector(".evt");
    const mr = mark?.getBoundingClientRect(), ir = ics?.getBoundingClientRect();
    return {
      seq: Number(row.dataset.zoom), mark: !!mark, label: mark?.getAttribute("aria-label") ?? null, first: !!mark && row.firstElementChild === mark,
      before: !!(mr && ir && mr.right <= ir.left + 0.5), size: mr ? [Math.round(mr.width), Math.round(mr.height)] : null, opacity: mark ? getComputedStyle(mark).opacity : null,
      text: evt?.textContent.replace(/\s+/g, " ").trim() ?? "", dots: !!evt?.querySelector(".dots"), nowrap: evt ? getComputedStyle(evt).whiteSpace === "nowrap" : false,
      cut: evt ? evt.scrollWidth > evt.clientWidth : false,
    };
  }));
  const marked = log.filter((r) => r.mark).map((r) => r.seq).sort();
  if (JSON.stringify(marked) !== JSON.stringify([...s.rows].sort())) wrong.push(`印の付いた行が違う: ${JSON.stringify(marked)}`);
  for (const r of log.filter((x) => x.mark)) {
    if (r.label !== "サブエージェント" || !r.first || !r.before) wrong.push(`${r.seq}: 印が行頭（タグのアイコンの前）にないか、読み上げ名が違う`);
    if (JSON.stringify(r.size) !== "[15,15]" || r.opacity !== "0.75") wrong.push(`${r.seq}: 印の大きさか不透明度が違う: ${JSON.stringify(r)}`);
  }
  const returned = log.find((r) => r.seq === s.returned);
  if (returned?.text !== `サブエージェントが返した: ${s.summary}` || !returned.nowrap || !returned.cut) wrong.push(`結果の要約の行が違う（1 行で「…」で切る）: ${JSON.stringify(returned)}`);
  const pending = log.find((r) => r.seq === s.pending);
  if (!pending?.dots || !pending.text.startsWith("サブエージェントが返した:")) wrong.push(`要約がまだない結果の行に点がない: ${JSON.stringify(pending)}`);
  await shoot(page, scene, "log");

  // 詳細: 結果の要約の行を押して開く。見出しにもマーク、見出しは「サブエージェントが返した」だけ、要約の全文を本文のフィールドに、下の段の頭にどのサブエージェントか
  await page.$eval(`#flow [data-zoom="${s.row}"]`, (el) => el.click());
  await zoomReady(page);
  const zoom = await page.evaluate((seqs) => Object.fromEntries(seqs.map((seq) => {
    const li = document.querySelector(`#zoomScroll li.zi[data-seq="${seq}"]`);
    const hd = li?.querySelector(".zhd");
    return [seq, {
      mark: !!hd?.querySelector(":scope > .submark"), first: hd?.firstElementChild?.classList.contains("submark") ?? false,
      title: li?.querySelector(".zttl")?.textContent.trim() ?? null,
      body: li?.querySelector(".zblk.body .zin")?.textContent.trim() ?? null,
      dots: !!li?.querySelector(".zblk.body .dots"),
      meta: li?.querySelector(".zmeta p, p.zmeta")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    }];
  })), s.rows);
  for (const seq of s.rows) if (!zoom[seq]?.mark || !zoom[seq].first) wrong.push(`詳細の ${seq} の見出しに印がない`);
  const r = zoom[s.returned];
  if (r?.title !== "サブエージェントが返した" || r.body !== s.summary || r.meta !== "サブエージェント（code-review）「/code-review medium 781」") wrong.push(`詳細の結果の要約が違う: ${JSON.stringify(r)}`);
  if (zoom[402]?.meta !== "サブエージェント（code-review）「/code-review medium 781」 · WebSearch") wrong.push(`詳細の下の段が違う: ${JSON.stringify(zoom[402])}`);
  if (!zoom[404]?.meta?.startsWith("サブエージェント（general-purpose）「main を push する」 · Bash")) wrong.push(`詳細の下の段が違う: ${JSON.stringify(zoom[404])}`);
  if (!zoom[s.pending]?.dots) wrong.push("詳細の、要約がまだない結果の本文の欄に点がない");
  await shoot(page, scene, "detail");
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `${scene.name}-${width}`;
  if (wrong.length) {
    failed = true;
    console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  } else console.log(`ok   ${name}`);
}
async function explainShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  // 「解説」が開く新しいタブは、外へ出ずに閉じる
  await context.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
  const page = await context.newPage();
  const popups = [];
  context.on("page", (p) => { popups.push(p); p.close().catch(() => {}); });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  // クリップボードにコピーしたものを残す。window.__clipFail を立てている間は、コピーを断る
  await page.addInitScript(() => {
    window.__clip = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (t) => (window.__clipFail ? Promise.reject(new Error("denied")) : (window.__clip.push(t), Promise.resolve())) },
    });
  });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 ? (suffix) => shoot(page, scene, suffix) : async () => {};
  const x = scene.explain;
  const item = (seq) => `#zoomScroll li.zi[data-seq="${seq}"]`;
  await page.$eval(`#flow [data-zoom="${x.row}"]`, (el) => el.click());
  await zoomReady(page);

  // Bash のコマンドのフィールドだけに、右上のコピー（アイコンだけ）と、下の段の右端の「🛟 解説 ↗」（サポートのセッションへのリンク）を置く
  const look = await page.evaluate(({ seqs, other }) => {
    const li = (seq) => document.querySelector(`#zoomScroll li.zi[data-seq="${seq}"]`);
    const one = (seq) => {
      const it = li(seq);
      if (!it) return null;
      const blk = it.querySelector(".zblk");
      const copy = blk?.querySelector(":scope > .zcopy");
      const ask = it.querySelector(".zmeta .zexplain");
      const br = blk?.getBoundingClientRect(), cr = copy?.getBoundingClientRect(), ar = ask?.getBoundingClientRect(), mr = it.querySelector(".zmeta")?.getBoundingClientRect();
      return {
        copy: !!copy, copyText: copy ? copy.textContent.trim() : null, copyLabel: copy?.getAttribute("aria-label") ?? null,
        copyCorner: !!(cr && br && Math.abs(cr.top - br.top) < 3 && Math.abs(br.right - cr.right - 6) < 2 && Math.round(cr.width) === 44 && Math.round(cr.height) === 44),
        ask: ask ? { tag: ask.tagName, text: ask.textContent.trim(), href: ask.getAttribute("href"), target: ask.getAttribute("target"), h: Math.round(ar.height), right: Math.round(mr.right - ar.right) } : null,
        meta: it.querySelector(".zmeta p")?.textContent ?? it.querySelector(".zmeta")?.textContent ?? null,
      };
    };
    return { bash: Object.fromEntries(seqs.map((s) => [s, one(s)])), other: one(other) };
  }, { seqs: Object.keys(x.bash).map(Number), other: x.other });
  for (const [seq, l] of Object.entries(look.bash)) {
    if (!l) { wrong.push(`Bash の出来事がない: ${seq}`); continue; }
    if (!l.copy || l.copyText !== "" || l.copyLabel !== "コピー" || !l.copyCorner) wrong.push(`コマンドの欄の右上に、印だけの 44px のコピーがない: ${seq} ${JSON.stringify(l)}`);
    if (!l.ask || l.ask.tag !== "A" || l.ask.text !== "🛟解説" || l.ask.href !== x.url || l.ask.target !== "_blank" || l.ask.h !== 44 || l.ask.right !== 8) wrong.push(`下の段の右端に「🛟 解説 ↗」（サポートへのリンク、高さ 44px）がない: ${seq} ${JSON.stringify(l.ask)}`);
    if (!l.meta?.startsWith("Bash")) wrong.push(`下の段の左がツールの名前で始まらない: ${seq} ${l.meta}`);
  }
  if (!look.other || look.other.copy || look.other.ask) wrong.push(`コマンドでない欄にコピーか解説を出している: ${JSON.stringify(look.other)}`);
  await page.$eval(item(x.row), (li) => li.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(100);
  await shot("detail");

  // 「解説」を押すと、サポートのチャットを新しいタブで開き、その記録の seq と打った人格を explain_command で頼む（コマンドの文は渡さない）。見た目は変わらず、何度でも押せる
  const asks = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "explain_command").map((c) => c.input));
  const before = await page.$eval(`${item(x.row)} .zexplain`, (a) => a.outerHTML);
  await page.click(`${item(x.row)} .zexplain`);
  await page.click(`${item(x.row)} .zexplain`);
  await page.waitForFunction(() => window.__calls.filter((c) => c.tool === "explain_command").length >= 2, null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  const want = { persona: scene.scope, seq: x.row };
  if (JSON.stringify(await asks()) !== JSON.stringify([want, want])) wrong.push(`「解説」の頼み方が違う（2 回押した）: ${JSON.stringify(await asks())}`);
  if (popups.length !== 2) wrong.push(`「解説」を押しても、サポートのチャットを開かない（開いた数 ${popups.length}）`);
  if ((await page.$eval(`${item(x.row)} .zexplain`, (a) => a.outerHTML)) !== before) wrong.push("「解説」を押すと見た目が変わる");
  if (await page.evaluate(() => !!document.querySelector("#toasts .toast"))) wrong.push("頼めたのに知らせが出る");
  // 頼めなければ知らせる（リンクはそのまま開く）
  await page.evaluate(() => { window.__explainFail = true; });
  await page.click(`${item(x.row)} .zexplain`);
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((t) => t.textContent.includes("解説を頼めません（試し）")), null, { timeout: 3000 }).catch(() => wrong.push("頼めなかったのに知らせない"));
  await page.evaluate(() => { window.__explainFail = false; });
  await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 }).catch(() => {});
  // 押してもコマンドのフィールドは開閉しない（フィールドの開閉はフィールドそのものを押したとき）
  if (await page.$eval(`${item(x.row)} .zblk`, (b) => b.classList.contains("open"))) wrong.push("「解説」を押すとコマンドの欄が開く");

  // コピーを押すとコマンドをコピーし、アイコンがチェックに替わって 2 秒で戻る。フィールドは開閉しない
  await page.click(`${item(x.row)} .zcopy`);
  await page.waitForSelector(`${item(x.row)} .zcopy.ok`, { timeout: 3000 }).catch(() => wrong.push("コピーを押しても印がチェックに替わらない"));
  const copied = await page.evaluate(({ sel }) => ({
    clip: window.__clip, label: document.querySelector(`${sel} .zcopy`)?.getAttribute("aria-label"),
    others: [...document.querySelectorAll("#zoomScroll .zcopy.ok")].length, open: document.querySelector(`${sel} .zblk`)?.classList.contains("open"),
  }), { sel: item(x.row) });
  if (JSON.stringify(copied.clip) !== JSON.stringify([x.bash[x.row]])) wrong.push(`クリップボードに写したものが違う: ${JSON.stringify(copied.clip)}`);
  if (copied.label !== "コピーしました" || copied.others !== 1) wrong.push(`コピーした欄だけを「コピーしました」にしていない: ${JSON.stringify(copied)}`);
  if (copied.open) wrong.push("コピーを押すとコマンドの欄が開く");
  await shot("copied");
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .zcopy.ok`), item(x.row), { timeout: 3500 }).catch(() => wrong.push("コピーの印が 2 秒で戻らない"));
  // コピーできなければ知らせる
  await page.evaluate(() => { window.__clipFail = true; });
  await page.click(`${item(x.row)} .zcopy`);
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((t) => t.textContent === "コマンドをコピーできませんでした"), null, { timeout: 3000 }).catch(() => wrong.push("写せなかったのに知らせない"));
  if (await page.evaluate((sel) => !!document.querySelector(`${sel} .zcopy.ok`), item(x.row))) wrong.push("写せなかったのにチェックにする");

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

// 1 つのコマンドからできた記録（#1064）。見本（Mc4・Mc5）と同じ 444×970 で、3 件をまとめた項目（zoom-parts-<明暗>-444-detail）と、
// 5 件をまとめた項目（-five）を撮る。360px は撮らずに確かめる。node test/panel/shots.mjs zoom-parts で、これだけを撮れる
for (const scene of partsScenes) {
  for (const size of [{ width: 444, height: 970 }, { width: 360, height: 800 }]) job(scene.name, (browser) => partsShot(browser, scene, size));
}

/**
 * 同じコマンドからできた記録を、詳細で 1 つの項目にまとめる（scene.parts）。時刻・コマンドのフィールド・下の段（ツールの名前と「🛟 解説 ↗」）は 1 つで、
 * 見出し（タグのアイコンと文）を記録の数だけ並べる。見出しの字と、コマンドの全文のうち対応する部分を同じ色（その色を 20% にした地と、同じ色の 2px の下線）にする。
 * 色は青・緑・オレンジ・紫の順で、5 つ目からは青に戻る。まとめない記録には色を付けない。コピーはコマンドの全文を写す。違う点を返す。
 */
async function partsShot(browser, scene, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  await page.addInitScript(() => {
    window.__clip = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t) => (window.__clip.push(t), Promise.resolve()) } });
  });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  const wrong = [];
  const shot = width === 444 ? (suffix) => shoot(page, scene, suffix) : async () => {};
  const x = scene.parts;
  const item = (seq) => `#zoomScroll li.zi[data-seq="${seq}"]`;
  await page.$eval(`#flow [data-zoom="${x.row}"]`, (el) => el.click());
  await zoomReady(page);

  const PALETTE = ["#2f7fd8", "#2e9e6a", "#c9831a", "#8e6ad8"];
  const got = await page.evaluate(({ groups, alone, palette }) => {
    // 色の見本。計算した値どうしで比べる
    const probe = document.createElement("span");
    document.body.append(probe);
    const look = (hex) => {
      probe.style.cssText = `background: color-mix(in srgb, ${hex} 20%, transparent); border-bottom: 2px solid ${hex}`;
      const s = getComputedStyle(probe);
      return { bg: s.backgroundColor, line: s.borderBottomColor };
    };
    const want = palette.map(look);
    probe.remove();
    const mark = (el) => {
      const s = getComputedStyle(el);
      const c = Number(el.dataset.c);
      return { text: el.textContent, c, ok: s.backgroundColor === want[c]?.bg && s.borderBottomColor === want[c]?.line && s.borderBottomWidth === "2px" && s.borderBottomStyle === "solid" };
    };
    const li = (seq) => document.querySelector(`#zoomScroll li.zi[data-seq="${seq}"]`);
    return {
      groups: groups.map((g) => {
        const it = li(g.seqs[0]);
        if (!it) return null;
        return {
          others: g.seqs.slice(1).filter((seq) => li(seq)).length,
          seqs: it.dataset.seqs ?? null,
          times: it.querySelectorAll(".ztime").length,
          heads: [...it.querySelectorAll(":scope > .zhd")].map((hd) => ({ icon: !!hd.querySelector(".ics svg"), marks: [...hd.querySelectorAll(".zpart")].map(mark), text: hd.textContent.trim() })),
          code: it.querySelectorAll(".zblk.code").length,
          text: it.querySelector(".zblk.code .zin")?.textContent ?? null,
          marks: [...it.querySelectorAll(".zblk.code .zin .zpart")].map(mark),
          ask: it.querySelectorAll(".zexplain").length,
          copy: it.querySelectorAll(".zcopy").length,
          meta: it.querySelector(".zmeta p")?.textContent ?? null,
        };
      }),
      alone: alone.map((seq) => ({ seq, here: !!li(seq), marks: li(seq)?.querySelectorAll(".zpart").length ?? 0 })),
    };
  }, { groups: x.groups, alone: x.alone, palette: PALETTE });
  x.groups.forEach((g, i) => {
    const s = got.groups[i];
    const name = `${g.seqs.length} 件の項目`;
    if (!s) { wrong.push(`${name}がない`); return; }
    if (s.others) wrong.push(`${name}: まとめた記録を別の項目にも出している`);
    // 読み足しで key が変わっても同じ項目を探せるよう、まとめた seq を全部持つ（zoomItemOf）
    if (s.seqs !== g.seqs.join(" ")) wrong.push(`${name}: data-seqs がまとめた記録の seq の並びでない: ${s.seqs}`);
    if (s.times !== 1 || s.code !== 1 || s.ask !== 1 || s.copy !== 1) wrong.push(`${name}: 時刻・コマンドの欄・解説・コピーが 1 つずつでない ${JSON.stringify(s)}`);
    if (s.heads.length !== g.seqs.length) wrong.push(`${name}: 見出しが記録の数だけない（${s.heads.length}）`);
    s.heads.forEach((h, k) => {
      if (!h.icon || h.marks.length !== 1 || h.marks[0].c !== g.colors[k] || !h.marks[0].ok || h.marks[0].text !== h.text) wrong.push(`${name}: ${k + 1} つ目の見出しが、アイコンと ${g.colors[k]} 番の色でハイライトした文になっていない ${JSON.stringify(h)}`);
    });
    if (s.text !== g.command) wrong.push(`${name}: コマンドの全文が違う: ${s.text}`);
    const pieces = s.marks.map((m) => m.text);
    if (JSON.stringify(pieces) !== JSON.stringify(g.pieces)) wrong.push(`${name}: ハイライトした部分が違う: ${JSON.stringify(pieces)}`);
    if (JSON.stringify(s.marks.map((m) => m.c)) !== JSON.stringify(g.colors) || !s.marks.every((m) => m.ok)) wrong.push(`${name}: 部分の色が見出しと合わない ${JSON.stringify(s.marks)}`);
    if (!s.meta?.startsWith("Bash")) wrong.push(`${name}: 下の段の左がツールの名前で始まらない: ${s.meta}`);
  });
  for (const a of got.alone) if (!a.here || a.marks) wrong.push(`まとめない記録がない、または色を付けている: ${JSON.stringify(a)}`);

  // コピーはコマンドの全文を写す
  const first = x.groups[0];
  await page.click(`${item(first.seqs[0])} .zcopy`);
  await page.waitForFunction(() => window.__clip.length > 0, null, { timeout: 3000 }).catch(() => {});
  const clip = await page.evaluate(() => window.__clip);
  if (JSON.stringify(clip) !== JSON.stringify([first.command])) wrong.push(`クリップボードに写したものが違う: ${JSON.stringify(clip)}`);
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .zcopy.ok`), item(first.seqs[0]), { timeout: 3500 }).catch(() => {});

  await page.$eval(item(first.seqs[0]), (li) => li.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(100);
  await shot("detail");
  await page.$eval(item(x.groups[1].seqs[0]), (li) => li.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(100);
  await shot("five");
  // まとめた記録のうち 2 件目の行を押して開いても、まとめた項目に印を付ける
  if (!(await backToLog(page))) wrong.push("ログのタブに戻れない");
  else {
    await page.$eval(`#flow [data-zoom="${first.seqs[1]}"]`, (el) => el.click());
    await zoomReady(page);
    if (!(await page.$eval(item(first.seqs[0]), (li) => li.classList.contains("sel")).catch(() => false))) wrong.push("まとめた記録の行を押して開いても、まとめた項目に印がない");
  }

  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

/**
 * 返事待ちのマーク（#449）が、返事待ちの人格（wait）と合っているか。違う点を返す。
 * 見出し: 表示中の人格が返事待ちなら、絵文字の右上に点（10px の --accent の丸、バーの地 --bg の 2px の縁）。読み上げ名とツールチップに「返事待ち」。
 * ☰（menu のとき。ドロワーを並べていない間）: 返事待ちの点は付けない（#1070 でインボックスの数のバッジに替えた。この場面には質問がないのでバッジも出ない）。エラーの赤い数も付けない。
 * 一覧の行: 返事待ちの人格は時刻の代わりに「返事待ち」（--accent）。ほかの行は時刻（--muted）。needs の文はどこにも出さない。
 */
async function awaitingChecks(page, scene, wait, menu) {
  const wrong = [];
  const got = await page.evaluate((needs) => {
    const colorOf = window.__color;
    const rect = (el) => el.getBoundingClientRect();
    const dotOf = (el) => {
      const dot = el?.querySelector(".await-dot");
      if (!dot) return null;
      const s = getComputedStyle(dot);
      const z = document.documentElement.currentCSSZoom || 1;
      const d = rect(dot), host = rect(dot.parentElement);
      return {
        size: [s.width, s.height, s.boxShadow.replace(/^.*\)\s*/, "")].join(" "),
        look: s.backgroundColor === colorOf("--accent") && s.boxShadow.startsWith(colorOf("--bg")) && s.borderRadius === "50%",
        text: dot.textContent,
        // 点の真ん中が、乗せた先（絵文字・☰）の右上の 4 分の 1 にあり、乗せた先から大きくはみ出さない
        corner: d.left + d.width / 2 > host.left + host.width / 2 && d.top + d.height / 2 < host.top + host.height / 2 && d.right <= host.right + 8 * z && d.top >= host.top - 8 * z,
      };
    };
    const h1 = document.querySelector("#bhead h1.bpn");
    const btn = document.getElementById("drawerBtn");
    return {
      head: dotOf(h1?.querySelector(".bpe")),
      emoji: h1?.querySelector(".bpe")?.textContent ?? null,
      headSaid: [h1?.getAttribute("title") ?? "", h1?.textContent ?? ""],
      menu: btn ? { dot: dotOf(btn), label: btn.getAttribute("aria-label"), err: !!btn.querySelector(".berr"), text: btn.textContent.trim() } : null,
      rows: [...document.querySelectorAll("#dlist li .row[data-go]")].map((r) => {
        const sub = r.querySelector(".sub");
        return { id: r.dataset.go, sub: sub?.textContent ?? null, accent: sub ? getComputedStyle(sub).color === colorOf("--accent") : null, muted: sub ? getComputedStyle(sub).color === colorOf("--muted") : null, label: r.closest("li").getAttribute("aria-label") };
      }),
      needs: document.body.textContent.includes(needs),
    };
  }, AWAITING_NEEDS);
  const self = wait.includes(scene.scope);
  const dotWrong = (d) => d.size !== "10px 10px 0px 0px 0px 2px" || !d.look || d.text !== "" || !d.corner;
  if (!!got.head !== self) wrong.push(self ? "表示中の人格が返事待ちなのに、見出しに点がない" : "見出しに返事待ちの点が残っている");
  if (got.head && dotWrong(got.head)) wrong.push(`見出しの点の形が違う: ${JSON.stringify(got.head)}`);
  if (got.emoji !== "🦊") wrong.push(`見出しの絵文字が違う: ${got.emoji}`);
  const said = (t) => t.includes("返事待ち");
  if (self ? !got.headSaid.every(said) : got.headSaid.some(said)) wrong.push(`見出しの読み上げ名とツールチップが違う: ${JSON.stringify(got.headSaid)}`);
  if (menu) {
    if (!got.menu) wrong.push("ドロワーを並べていないのに「☰」がない");
    else {
      // 「☰」には返事待ちの点を付けない（インボックスの数のバッジに替えた。#1070）。この場面には質問がないので、バッジも出さない
      if (got.menu.dot) wrong.push("「☰」に返事待ちの点が残っている");
      if (got.menu.label.includes("返事待ち")) wrong.push(`「☰」の読み上げ名が違う: ${got.menu.label}`);
      if (got.menu.err || /エラー|\d/.test(got.menu.label) || got.menu.text) wrong.push(`「☰」に数を出している: ${JSON.stringify(got.menu)}`);
    }
  } else if (got.menu) wrong.push("ドロワーを並べているのに、見出しの帯に「☰」がある");
  // 「返事待ち」を出す行。畳んだリポジトリの行（#797）は、担当が返事待ちでもメインの id の行に出す
  const shows = wait.length ? scene.shows : [];
  for (const r of got.rows) {
    const on = shows.includes(r.id);
    if (on ? r.sub !== "返事待ち" || !r.accent : r.sub === "返事待ち" || (r.sub !== null && !r.muted)) wrong.push(`一覧の行 ${r.id} が違う: ${JSON.stringify(r)}`);
    if (r.label.includes("返事待ち") !== on) wrong.push(`一覧の行 ${r.id} の読み上げ名が違う: ${r.label}`);
  }
  if (shows.some((id) => !got.rows.some((r) => r.id === id))) wrong.push(`返事待ちの人格の行がない: ${got.rows.map((r) => r.id).join(", ")}`);
  if (got.needs) wrong.push("needs の文を盤に出している");
  return wrong;
}

// 返事待ちのマーク（#449。awaitingScenes）。閉じた幅（360px。ドロワーを重ねて出す）では ☰ と見出しの点を撮り、一覧を開いて行の「返事待ち」を撮る（-drawer）。
// 並べた幅（大きな画面の 1440×960。☰ がない）では、見出しの点と行で分かる。どちらも、返事待ちが外れたらマークを消す（-cleared）
for (const scene of awaitingScenes) {
  for (const { width, height, menu } of [{ width: 360, height: 800, menu: true }, { ...LARGE_SCREEN, menu: false }]) job(scene.name, async (browser) => {
    const large = width === LARGE_SCREEN.width;
    const context = await browser.newContext({ viewport: { width, height }, ...(large ? { screen: { width, height } } : {}), deviceScaleFactor: 2, colorScheme: scene.colorScheme });
    await context.addInitScript(colorHelper);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const wrong = [];
    if ((await page.evaluate(() => document.documentElement.classList.contains("den-dock"))) === menu) wrong.push(menu ? "閉じた幅でドロワーを並べている" : "並べた幅でドロワーを並べていない");
    wrong.push(...(await awaitingChecks(page, scene, scene.wait, menu)));
    await shoot(page, scene);
    if (menu) {
      wrong.push(...(await openDrawer(page)));
      await page.waitForTimeout(300);
      wrong.push(...(await awaitingChecks(page, scene, scene.wait, menu)).map((w) => `一覧を開いて: ${w}`));
      await shoot(page, scene, "drawer");
    }
    // 返事待ちが外れたら（den が一覧を送り直したら）、マークを消す
    await page.evaluate((ids) => {
      for (const id of ids) window.__setAwaiting(id, false);
      window.__poll();
    }, scene.wait);
    await page.waitForFunction(() => !document.querySelector(".await-dot, #dlist .sub.await"), null, { timeout: 5000 }).catch(() => wrong.push("返事待ちが外れても印が消えない"));
    wrong.push(...(await awaitingChecks(page, scene, [], menu)).map((w) => `外れた後: ${w}`));
    await shoot(page, scene, "cleared");
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 返事待ちの人格を一覧で押したら、答えを待つ一番新しい質問のカードの上端を、ヘッダーのバーの 16px 下に置く（#821。awaitingJumpScenes）。
// 閉じた幅（360×800。ドロワーを重ねて出す）と並べた幅（大きな画面の 1440×960）で、同じリポジトリの担当（質問は読んである）へ移った所（awaiting-jump-<明暗>-<幅>-jump）と、
// 別のリポジトリの人格（移ってから質問を読む）へ移った所（-jump-other）を撮る。返事待ちでない人格を押したら、今のまま一番下から見せる。
// カードが画面より高い所（360×400。-tall）でも、カードの上端で止める。just shots awaiting-jump で、これだけを撮れる。
// 待っている間のドロワーの中のスクロールでは待つのをやめないこと、並べた幅でログが見えていればペインの組を替えないこと、
// 1 列の詳細のタブから表示中の人格の行を押しても移ること（撮らない）も確かめる
for (const scene of awaitingJumpScenes) {
  const sizes = [{ width: 360, height: 800 }, { ...LARGE_SCREEN }, ...(scene.colorScheme ? [] : [{ width: 360, height: 400, tall: true }])];
  for (const size of sizes) job(scene.name, (browser) => awaitingJumpShot(browser, scene, size));
}
async function awaitingJumpShot(browser, scene, { width, height, tall = false }) {
  const large = width === LARGE_SCREEN.width;
  const context = await browser.newContext({ viewport: { width, height }, ...(large ? { screen: { width, height } } : {}), deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const payloads = structuredClone(scene.payloads);
  const laterId = scene.jumps[1].id;
  const later = payloads.questions.filter((x) => x.persona === laterId);
  payloads.questions = payloads.questions.filter((x) => x.persona !== laterId);
  await addStub(page, { scope: scene.scope, payloads });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#flow .stream > li");
  await page.waitForSelector("#dlist .row", { state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const wrong = [];
  const atBottom = () => page.evaluate(() => { const el = document.getElementById("flow"); return !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 2; });
  /** カードの上端と、ヘッダーのバーの下端の間（コンソールの px）。カードがなければ null。 */
  const gapOf = (q) => page.evaluate((q) => {
    const li = document.querySelector(`#flow .stream > li.q[data-qid="${q}"]`);
    const bar = document.getElementById("bhead");
    if (!li || !bar) return null;
    const z = document.documentElement.currentCSSZoom || 1;
    return { gap: (li.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) / z, taller: li.offsetHeight > document.getElementById("flow").clientHeight };
  }, q);
  /** 一覧で人格 id の行を押す（閉じた幅では、先に一覧を開く）。 */
  const press = async (id) => {
    wrong.push(...(await openDrawer(page)));
    await page.waitForTimeout(300);
    await page.click(`#dlist [data-go="${id}"] .id`);
  };
  if (!(await atBottom())) wrong.push("返事待ちでない den を開いたのに、流れの一番下にいない");
  /** カードの上端がヘッダーのバーの 16px 下にあるか。違う点を返す。 */
  const placed = async (id, q, when = "") => {
    const got = await gapOf(q);
    const out = [];
    if (!got || Math.abs(got.gap - 16) > 1) out.push(`${when}${id} を押した後、カード ${q} の上端がヘッダーのバーの 16px 下にない: ${got ? got.gap.toFixed(1) : "カードなし"}`);
    if (got && tall && !got.taller) out.push(`カード ${q} が画面より高くない（場面が確かめたいものになっていない）`);
    if (await atBottom()) out.push(`${when}${id} を押した後も、流れの一番下にいる`);
    return out;
  };
  // 並べた幅では、イシューの組を選んでいても（ログの列は見えている）、押した後に組を替えない
  if (large) await page.click('.bswitch [data-tab="issues"]');
  for (const [i, { id, q }] of scene.jumps.entries()) {
    // 質問は全リポジトリの分を読む（#1070）。2 人目（lunch）の質問は、移る直前に届いて読み直しを止めている間に移る（読み終えるまでカードがない）
    if (i === 1) await page.evaluate((qs) => { window.__questionsHold = true; for (const x of qs) window.__addQuestion(x); }, later);
    await press(id);
    await page.waitForFunction((id) => location.pathname === `/p/${encodeURIComponent(id)}`, id, { timeout: 3000 }).catch(() => wrong.push(`${id} の行を押しても移らない`));
    // 別のリポジトリへ移ったときは、質問を読み終えるまでカードがない。届いたら移る。待っている間にドロワーの中でスクロールしても、待つのをやめない
    if (i === 1) {
      await page.waitForTimeout(300);
      if (await page.$(`#flow .stream > li.q[data-qid="${q}"]`)) wrong.push(`${id} の質問を読む前からカードがある`);
      await page.evaluate(() => {
        const list = document.getElementById("dlist");
        list.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
        list.dispatchEvent(new TouchEvent("touchmove", { bubbles: true }));
      });
      await page.evaluate(() => { window.__questionsHold = false; window.__questionsRelease(); });
    }
    await page.waitForSelector(`#flow .stream > li.q[data-qid="${q}"]`, { timeout: 3000 }).catch(() => wrong.push(`${id} のカード ${q} が出ない`));
    await page.waitForTimeout(500);
    wrong.push(...(await placed(id, q)));
    if (await page.$(".freshpill")) wrong.push(`${id} を押しただけで「新しい記録」のバッジが出た`);
    if (large && !(await page.$('.bswitch [data-tab="issues"][aria-pressed="true"]'))) wrong.push(`${id} を押したら、ログの列が見えていたのに面の組を替えた`);
    await shoot(page, scene, [tall ? "tall" : null, i === 0 ? "jump" : "jump-other"].filter(Boolean).join("-"));
  }
  // 1 列で詳細のタブを開いてから、表示中の返事待ちの人格の行を押しても、カードへ移る（詳細から戻るログの位置より先に移る）
  if (!large && !tall) {
    const { id, q } = scene.jumps[1];
    // ログの途中（カードより下で、一番下でない所。詳細から戻るときに戻す位置を覚える）で、見えている記録の行を押す
    await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight - el.clientHeight - 300; });
    await page.waitForTimeout(500);
    const row = await page.evaluateHandle(() => {
      const box = document.getElementById("flow").getBoundingClientRect();
      return [...document.querySelectorAll("#flow .stream > li.ev")].find((li) => { const r = li.getBoundingClientRect(); return r.top > box.top + 80 && r.bottom < box.bottom - 120; });
    });
    if (row.asElement()) await row.asElement().click();
    else wrong.push("ログの途中に、押せる出来事の行が見えていない");
    await page.waitForSelector("#zoomScroll", { timeout: 3000 }).catch(() => wrong.push("ログの行を押しても詳細のタブにならない"));
    await page.waitForTimeout(300);
    // 詳細のタブではバーに「☰」がないので、ドロワーの行を直に押す。ログに戻して描いたときにもう移っている（後の描き直しを待って移るのではない）
    const first = await page.evaluate(async ({ id, q }) => {
      document.querySelector(`#dlist [data-go="${id}"] .id`).click();
      await new Promise((r) => requestAnimationFrame(r));
      const li = document.querySelector(`#flow .stream > li.q[data-qid="${q}"]`);
      const bar = document.getElementById("bhead");
      return li && bar ? (li.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) / (document.documentElement.currentCSSZoom || 1) : null;
    }, { id, q });
    if (first === null || Math.abs(first - 16) > 1) wrong.push(`詳細のタブから ${id} を押して描いたとき、カード ${q} へ移っていない: ${first === null ? "カードなし" : first.toFixed(1)}`);
    await page.waitForTimeout(500);
    wrong.push(...(await placed(id, q, "詳細のタブから ")));
  }
  // 返事待ちでない人格（den）を押したら、今のまま一番下から見せる
  await press("den");
  await page.waitForFunction(() => location.pathname === "/p/den", null, { timeout: 3000 }).catch(() => wrong.push("den の行を押しても移らない"));
  await page.waitForTimeout(500);
  if (!(await atBottom())) wrong.push("返事待ちでない den を押したら、流れの一番下にいない");
  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}x${height}${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
}

// 3 列のイシューの列の作業中（workingScenes）。大きな画面（1440×960）で、固定の枠（開いた形 -working、折りたたんだ形 -working-folded）、
// ほかの人格のまとまり、ずらしたボタン（作業中の行の「マージ権」、イシューの行の「進める」。-swipe-<内容>）を撮る
for (const scene of workingScenes) job(scene.name, async (browser) => {
  const { width, height } = LARGE_SCREEN;
  const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#wcol .worksec .work");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const wrong = [];
  if ((await page.evaluate(() => document.querySelectorAll("#view .wcols > .wc").length)) !== 3) wrong.push("3 列でない");
  // 枠はイシューの列の一番上（見出しのバーのすぐ下）
  const under = await page.evaluate(() => Math.round(document.getElementById("wmine").getBoundingClientRect().top - document.querySelector(".wcols > .bhead").getBoundingClientRect().bottom));
  if (under !== 0) wrong.push(`作業中の枠がイシューの列の一番上（見出しの帯のすぐ下）にない: ${under}`);
  wrong.push(...(await mineChecks(page, scene)), ...(await swipeShots(page, scene)));
  await shoot(page, scene);
  const bad = await overflow(page);
  const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${scene.name} ${width}px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
});

// アプリとして開き、タイトルバーをなくしたウィンドウ（Window Controls Overlay）。ウィンドウの操作ボタン（最小化・最大化・閉じる）の場所は env(titlebar-area-*) から決める。
// ブラウザ（CDP）では env(titlebar-area-*) を与えられないので、コンソールの CSS がそれを受ける --tb-x・--tb-w を差し替えて形を確かめる（env() と同じく zoom で縮む px で渡す）。
// 操作ボタンの高さ（titlebar-area-height）は、見出しのバーに収まることだけを確かめる。
// Windows は右上に幅 138px（46px × 3）・高さ 33px、macOS は左上に幅 78px。撮る画像には、操作ボタンの場所にマーク（─ ☐ ✕）を重ねて描く。
// web-wco-<明暗>-1440（3 列。操作ボタンはバーの右の側（イシューの列の上）の右に重なり、マージ権の切り替えは左に寄る）、-1440-folded（ドロワーをたたんだ 4 列）、
// -960（2 列。バーの右端の「ログ | イシュー」は操作ボタンの左）、-960-issues（「イシュー」に替えた形）、-960-drawer（重ねて出した左のドロワー）、
// web-wco-mac-1440（操作ボタンが左上。ドロワーの見出しの「☰」はその右）、-1440-folded（バーの「☰」はその右）、
// web-wco-none-<幅>（与えない。ふつうのタイトルバーに戻したとき。操作ボタンの場所を空けずに描く）
{
  const WIN = { side: "right", w: 138, h: 33 };
  const MAC = { side: "left", w: 78, h: 28 };
  /** ウィンドウの操作ボタンの場所（コンソールの CSS が受ける値と、画面の px の箱）。 */
  const controlsOf = (wco, width) => {
    if (!wco) return null;
    const x = wco.side === "left" ? wco.w : 0;
    return { css: `:root { --tb-x: ${x}px; --tb-w: ${width - wco.w}px; }`, box: wco.side === "left" ? { left: 0, right: wco.w, top: 0, bottom: wco.h } : { left: width - wco.w, right: width, top: 0, bottom: wco.h } };
  };
  /** 操作ボタンの場所に重なる、押せるもの（見えているボタン・リンク・入力フィールド）を返す。 */
  const covered = (page, box) => page.evaluate((box) => {
    const hit = [];
    for (const el of document.querySelectorAll("button, a[href], input, .seg")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (el.closest("[hidden]")) continue;
      // 画面の外（たたんだドロワー）は数えない
      if (r.right <= 0 || r.left >= innerWidth) continue;
      if (r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) hit.push(el.id || el.className || el.tagName);
    }
    return hit;
  }, box);
  /** 撮る画像に、操作ボタンの場所のマークを重ねる（押下は通す）。 */
  const markControls = (page, box, side) => page.evaluate(({ box, side }) => {
    const el = document.createElement("div");
    el.id = "wcoMark";
    const glyphs = side === "left" ? ["●", "●", "●"] : ["─", "☐", "✕"];
    el.style.cssText = `position:fixed;z-index:99;pointer-events:none;left:${box.left}px;top:${box.top}px;width:${box.right - box.left}px;height:${box.bottom - box.top}px;display:flex;align-items:center;justify-content:space-around;font:14px system-ui;color:rgba(128,128,128,.9);outline:1px dashed rgba(128,128,128,.6);zoom:${1 / (document.documentElement.currentCSSZoom || 1)}`;
    for (const g of glyphs) el.append(Object.assign(document.createElement("span"), { textContent: g }));
    document.body.append(el);
  }, { box, side });
  const shootMarked = async (page, name, box, side) => {
    await moveAway(page);
    if (box) await markControls(page, box, side);
    await page.screenshot({ path: `${OUT}/${name}.png`, animations: "disabled" });
    await page.evaluate(() => document.getElementById("wcoMark")?.remove());
  };
  const cases = [
    ...wideScenes.flatMap((scene) => [{ ...LARGE_SCREEN, cols: 3 }, { width: LARGE_SCREEN.height, height: LARGE_SCREEN.width, cols: 2 }].map((s) => ({ scene, ...s, wco: WIN, name: `web-wco-${scene.colorScheme ?? "light"}` }))),
    { scene: wideScenes[0], ...LARGE_SCREEN, cols: 3, wco: MAC, name: "web-wco-mac" },
    { scene: wideScenes[0], ...LARGE_SCREEN, cols: 3, wco: null, name: "web-wco-none" },
    { scene: wideScenes[0], width: LARGE_SCREEN.height, height: LARGE_SCREEN.width, cols: 2, wco: null, name: "web-wco-none" },
  ];
  for (const { scene, width, height, cols, wco, name } of cases) job(name, async (browser) => {
    const wrong = [];
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light" });
    await context.addInitScript(colorHelper);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    const ctl = controlsOf(wco, width);
    if (ctl) await page.addStyleTag({ content: ctl.css });
    await page.waitForSelector("#flow .stream > li");
    await page.waitForFunction(() => { const w = document.querySelector("#wcol .worksec"); return w ? !w.textContent.includes("読み込み中") : !!document.querySelector("#tab-issues"); });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const box = ctl?.box;
    const side = wco?.side;
    // コンソールの実際の列の数が場面の列の数と違えば、ほかを測らずに止める（ないものを測って投げない）
    const shownCols = await page.evaluate(() => document.querySelectorAll("#view .wcols > .wc").length || 1);
    if (shownCols !== cols) {
      failed = true;
      console.log(`FAIL ${name} ${width}×${height} ${cols} 列の場面なのに、盤が ${shownCols} 列で描いている${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
      await context.close();
      return;
    }
    // コンソールの CSS が読んだ操作ボタンの場所（コンソールの px）。与えなければ 0
    const got = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.cssText = "position:absolute;width:var(--wco-l);height:var(--wco-r)";
      document.body.append(probe);
      const z = document.documentElement.currentCSSZoom || 1;
      const r = probe.getBoundingClientRect();
      probe.remove();
      return { l: r.width, r: r.height, z };
    });
    const wantL = side === "left" ? wco.w : 0, wantR = side === "right" ? wco.w : 0;
    if (Math.abs(got.l - wantL) > 0.5 || Math.abs(got.r - wantR) > 0.5) wrong.push(`操作ボタンの場所の読み方が違う: ${JSON.stringify(got)}（左 ${wantL}、右 ${wantR}）`);
    const r = (sel) => page.evaluate((sel) => document.querySelector(sel)?.getBoundingClientRect().toJSON() ?? null, sel);
    const hits = async (what) => { if (box) for (const h of await covered(page, box)) wrong.push(`${what}: 操作ボタンの場所に押せるものがある: ${h}`); };
    await hits("初めの形");
    if (box) {
      const band = await r("#bhead");
      if (band.bottom < box.bottom) wrong.push(`操作ボタン（高さ ${box.bottom}）が見出しの帯（${band.bottom}）に収まらない`);
    }
    if (cols === 3) {
      // 3 列: バーの右の側（イシューの列の上）のマージ権の切り替えは左に寄せ、左端は一覧の内容の左端。操作ボタンは右の側の右に重なる（左の側の右は空けない）
      const head = await r("#bhead2"), seg = await r("#bhead2 .mseg"), col = await r(".wcolsec");
      const pad = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("bhead2")).paddingLeft) * (document.documentElement.currentCSSZoom || 1));
      if (Math.abs(seg.left - head.left - pad) > 1) wrong.push(`帯の右の側で、マージ権の切り替えが左に寄っていない: ${seg.left - head.left} / ${pad}`);
      if (side === "right" && Math.abs(col.right - width) > 1) wrong.push(`イシューの列が窓の右端まで届いていない: ${col.right}`);
      const band = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("bhead")).paddingRight));
      if (band !== 8) wrong.push(`3 列で帯の左の側の右に操作ボタンの場所を空けている: ${band}`);
      const right = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("bhead2")).paddingRight));
      const roomR = side === "right" ? wco.w / got.z : 0;
      if (Math.abs(right - 8 - roomR) > 0.5) wrong.push(`帯の右の側の右に、操作ボタンの場所を${roomR ? "空けていない" : "空けている"}: ${right}`);
      // ドロワーの見出しの「☰」は、左上の操作ボタン（macOS）の右
      const menu = await r("#drawerMenu");
      if (side === "left" && menu.left < box.right) wrong.push(`ドロワーの「☰」が操作ボタンにかかる: ${menu.left}`);
      if (!box && menu.left > 4 * got.z + 1) wrong.push(`与えないのに、ドロワーの「☰」の左を空けている: ${menu.left}`);
      await shootMarked(page, `${name}-${width}`, box, side);
      // たたむと、バーの「☰」がウィンドウの左端に来る（macOS は操作ボタンの右）
      await page.click("#drawerMenu");
      await page.waitForFunction(() => !document.documentElement.classList.contains("den-dock"));
      await page.waitForTimeout(300);
      const btn = await r("#drawerBtn");
      if (side === "left" && btn.left < box.right) wrong.push(`たたんだ帯の「☰」が操作ボタンにかかる: ${btn.left}`);
      if (side !== "left" && btn.left > 4 * got.z + 1) wrong.push(`たたんだ帯の「☰」の左を空けている: ${btn.left}`);
      await hits("ドロワーをたたんだ形");
      await shootMarked(page, `${name}-${width}-folded`, box, side);
    } else {
      // 2 列: バーの右端の「ログ | イシュー」の切り替えは操作ボタンの左。与えなければウィンドウの右端に寄る。左の操作（絞り込みかマージ権）はその 48px 左
      const pairChecks = async (what, ctlSel) => {
        const sw = await r("#bhead .bswitch");
        if (box && sw.right > box.left) wrong.push(`${what}: 切り替えが操作ボタンにかかる: ${sw.right} / ${box.left}`);
        if (box && box.left - sw.right > 4 * got.z + 1) wrong.push(`${what}: 切り替えが操作ボタンのすぐ左にない: ${sw.right} / ${box.left}`);
        if (!box && width - sw.right > 4 * got.z + 1) wrong.push(`${what}: 与えないのに、切り替えの右を空けている: ${sw.right}`);
        const c = await r(ctlSel);
        const gap = (sw.left - c.right) / got.z;
        if (Math.abs(gap - 48) > 0.5) wrong.push(`${what}: 2 列で、左の操作と切り替えの間が 48px でない: ${gap}`);
        if (box && c.right > box.left) wrong.push(`${what}: 左の操作が操作ボタンにかかる: ${c.right} / ${box.left}`);
      };
      await pairChecks("ログ", "#feedBox");
      await shootMarked(page, `${name}-${width}`, box, side);
      await page.click("#tab-issues");
      await page.waitForSelector("#wcol .worksec");
      await page.waitForTimeout(400);
      await pairChecks("イシュー", "#bhead .mseg");
      await hits("イシュー");
      await shootMarked(page, `${name}-${width}-issues`, box, side);
      await page.click("#tab-log");
      await page.waitForSelector("#flow .stream > li");
      wrong.push(...(await openDrawer(page)));
      await page.waitForTimeout(300);
      await hits("重ねて出したドロワー");
      if (box) await shootMarked(page, `${name}-${width}-drawer`, box, side);
    }
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${name} ${width}×${height}${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
}

// 大きな画面（画面の長い辺が 1200px 以上）では、コンソールの全体を 0.875 倍で描く（画面 1440×960 の desk-wide-<明暗>-1440）。
// 主な操作が指（pointer: coarse）でマウスもつながった画面（タッチ画面の付いた Windows）も同じ（desk-hybrid-1440）。倍率はマウスがつながっているかでは決めない。
// 幅 1440px で 3 列（ログ、詳細、イシュー）になり、本文の 16px は 14px 相当、ドロワーの 340px は 297.5px 相当で描く。ドロワーは画面の高さいっぱい。
// 列の数は縮めたあとの大きさで測る（2 列は 800 × 0.875 = 700px から、ドロワーを並べて 3 列は 1516 × 0.875 = 1326.5px から）。ウィンドウの大きさを変えても倍率は変わらない。
// 小さな画面（スマホ。412×915 の desk-phone-412、横向きの 915×412 の desk-phone-915）は 1 倍のまま。
// タブレット（1280×800）は、縦向き（desk-tablet-800）も横向き（desk-tablet-1280）も 0.875 倍
{
  // Playwright の hasTouch では、主な操作と、つながった操作がそろって変わる（指だけか、マウスだけ）。
  // 主な操作が指でマウスもつながった画面は、Chromium の起動の設定で作る（PointerType: 指 2、マウス 4。HoverType: なし 1、あり 2）
  // その画面は、その設定で起動した別のブラウザで開く（仕事ごとに起動して閉じる）
  const desks = [
    ...wideScenes.map((scene) => ({ scene, coarse: false })),
    { scene: { ...wideScenes[0], name: "hybrid" }, coarse: true },
  ];
  for (const { scene, coarse } of desks) job(`desk-${scene.name}`, async (shared) => {
    const browser = coarse ? await chromium.launch({ args: ["--blink-settings=primaryPointerType=2,availablePointerTypes=6,primaryHoverType=1,availableHoverTypes=3"] }) : shared;
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 820 }, screen: LARGE_SCREEN, deviceScaleFactor: 2, colorScheme: scene.colorScheme ?? "light", hasTouch: false });
      await context.addInitScript(colorHelper);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await addStub(page,{ scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client });
      await page.goto(pageOf(scene), { waitUntil: "load" });
      await page.waitForSelector("#flow .stream > li");
      await page.waitForFunction(() => { const w = document.querySelector("#wcol .worksec"); return !!w && !w.textContent.includes("読み込み中"); });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForSelector("#zoomScroll .ztl");
      await page.waitForTimeout(300);
      const wrong = await wideLayout(page, scene, 3);
      // イシューの列の初めの位置（rowAt。画面の座標を倍率で割ってコンソールの px にする）。0.875 倍でも、一番古い閉じた PR の行が見出しのバーの線のすぐ下に来て、マークは線の上に隠れる
      const c = await page.evaluate(() => {
        const el = document.getElementById("wcol");
        const line = el.getBoundingClientRect().top;
        const mark = el.querySelector(".worksec > .wolder");
        const first = el.querySelector(".worksec > .work > li");
        return { mark: mark && Math.round(mark.getBoundingClientRect().bottom - line), row: first && Math.round(first.getBoundingClientRect().top - line) };
      });
      if (c.mark === null) wrong.push("イシューの列に「前を読み込んでいます」の印がない");
      else if (c.mark > 0) wrong.push(`イシューの列の初めの位置で、印が見出しの線の下に見えている: ${JSON.stringify(c)}`);
      if (c.row === null || Math.abs(c.row) > 1) wrong.push(`イシューの列の初めの位置で、一番古い閉じた PR の行が見出しの線のすぐ下にない: ${JSON.stringify(c)}`);
      const m = await page.evaluate(() => {
        const bub = document.querySelector("#flow .bub");
        const drawer = document.getElementById("drawer").getBoundingClientRect();
        return {
          large: document.documentElement.classList.contains("den-large"),
          coarse: matchMedia("(pointer: coarse)").matches,
          z: document.documentElement.currentCSSZoom,
          body: bub && parseFloat(getComputedStyle(bub).fontSize) * document.documentElement.currentCSSZoom,
          drawer: { width: drawer.width, top: drawer.top, bottom: drawer.bottom },
          h: innerHeight,
        };
      });
      if (!m.large) wrong.push("画面 1440×960 で、html に den-large が付いていない");
      if (m.coarse !== coarse) wrong.push(coarse ? "主な操作が指（pointer: coarse）の画面になっていない" : "主な操作が指（pointer: coarse）の画面になっている");
      if (m.z !== 0.875) wrong.push(`盤の倍率が 0.875 でない: ${m.z}`);
      if (m.body === null || Math.abs(m.body - 14) > 0.01) wrong.push(`本文が 14px 相当でない: ${m.body}`);
      if (Math.abs(m.drawer.width - 297.5) > 0.5) wrong.push(`ドロワーの幅が 297.5px 相当でない: ${m.drawer.width}`);
      if (Math.abs(m.drawer.top) > 0.5 || Math.abs(m.drawer.bottom - m.h) > 0.5) wrong.push(`ドロワーが画面の高さいっぱいでない: ${JSON.stringify(m.drawer)} / ${m.h}`);
      await shoot(page, { name: `desk-${scene.name}` });
      const bad = await overflow(page);
      // ウィンドウの大きさを変えても倍率は変わらない（Playwright の setViewportSize は screen もウィンドウに合わせるので、画面が小さくなっても開いたときの倍率のまま）
      for (const [w, n] of [[699, 1], [700, 2], [1326, 2], [1327, 3]]) {
        await page.setViewportSize({ width: w, height: 820 });
        await page.waitForTimeout(150);
        const now = await page.evaluate(() => ({ cols: document.querySelectorAll("#view .wcols > .wc").length || 1, z: document.documentElement.currentCSSZoom }));
        if (now.z !== 0.875) wrong.push(`幅 ${w}px にすると、盤の倍率が 0.875 でなくなる: ${now.z}`);
        if (now.cols !== n) wrong.push(`幅 ${w}px で ${n} 列でない: ${now.cols}`);
        if (n > 1) wrong.push(...(await wideLayout(page, scene, n)).map((x) => `幅 ${w}px: ${x}`), ...(await statusChecks(page, scene)).map((x) => `幅 ${w}px: ステータスバー: ${x}`));
        bad.push(...(await overflow(page)).map((x) => `${x}（${w}px）`));
      }
      // 幅で分ける @media は、どれも小さな画面（:where(:root:not(.den-large))）と大きな画面（:where(:root.den-large)）で同じ内容を書き分ける。
      // 大きな画面の幅は --large-zoom から出した値（小さな画面の幅 × --large-zoom）
      const mq = await page.evaluate(() => {
        const large = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--large-zoom"));
        const rules = [];
        const walk = (list) => {
          for (const r of list) {
            if (r.media) {
              const text = r.conditionText ?? r.media.mediaText;
              if (/(min|max)-width/.test(text)) rules.push({ text, body: [...r.cssRules].map((x) => x.cssText) });
            } else if (r.cssRules) walk(r.cssRules);
          }
        };
        for (const s of document.styleSheets) { try { walk(s.cssRules); } catch { /* 読めない外の表 */ } }
        return { large, rules };
      });
      if (!(mq.large > 0 && mq.large < 1)) wrong.push(`--large-zoom が読めない: ${mq.large}`);
      const SMALL = ":where(:root:not(.den-large))", LARGE = ":where(:root.den-large)";
      const sideOf = (body) => (body.every((t) => t.startsWith(SMALL)) ? "small" : body.every((t) => t.startsWith(LARGE)) ? "large" : null);
      const strip = (body) => body.map((t) => t.replace(SMALL, "").replace(LARGE, "")).join("\n");
      const smalls = mq.rules.filter((r) => sideOf(r.body) === "small");
      const larges = mq.rules.filter((r) => sideOf(r.body) === "large");
      if (smalls.length < 1) wrong.push(`幅で分ける @media が見つからない: ${smalls.length}`);
      for (const r of mq.rules.filter((r) => !sideOf(r.body))) wrong.push(`幅で分ける @media の中身が、大きな画面かどうかで書き分けていない: ${r.text}`);
      for (const s of smalls) {
        const m = s.text.match(/^\((min|max)-width: ([\d.]+)px\)$/);
        const pair = larges.filter((l) => strip(l.body) === strip(s.body));
        if (!m || pair.length !== 1) { wrong.push(`大きな画面の @media が 1 つだけ対になっていない: ${s.text}（${pair.length}）`); continue; }
        const lm = pair[0].text.match(/^\((min|max)-width: ([\d.]+)px\)$/);
        if (!lm || lm[1] !== m[1] || Math.abs(Number(lm[2]) - Number(m[2]) * mq.large) > 0.02) wrong.push(`大きな画面の @media の幅が --large-zoom から出した値でない: ${s.text} / ${pair[0].text}（${Number(m[2]) * mq.large}px）`);
      }
      if (larges.length !== smalls.length) wrong.push(`大きな画面の @media の数が小さな画面と違う: ${larges.length} / ${smalls.length}`);
      // ドロワーを並べるのは、縮めたあとの大きさで 1140px（ドロワーの幅 + 2 列の幅）から（ウィンドウの幅 997.5px から）。並べると CSS でも列になる（position が fixed でない）
      for (const w of [997, 998]) {
        await page.setViewportSize({ width: w, height: 820 });
        await page.waitForTimeout(150);
        const d = await page.evaluate(() => ({ cls: document.documentElement.classList.contains("den-dock"), fixed: getComputedStyle(document.getElementById("drawer")).position === "fixed" }));
        if (d.cls !== w >= 998 || d.fixed === d.cls) wrong.push(`幅 ${w}px で、ドロワーを並べるかが 997.5px で切り替わらない: ${JSON.stringify(d)}`);
      }
      // マウスをつなぐ・外すことでは、倍率も列の数も変わらない（外したことはタッチの真似（CDP）で作る。明暗は見た目だけの違いなので、明るい方だけ）
      if (scene.colorScheme !== "dark") {
        await page.setViewportSize({ width: 1440, height: 820 });
        await page.waitForFunction(() => document.querySelectorAll("#view .wcols > .wc").length === 3, null, { timeout: 5000 }).catch(() => {});
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
        await page.waitForTimeout(300);
        const t = await page.evaluate(() => ({ fine: matchMedia("(any-pointer: fine)").matches, z: document.documentElement.currentCSSZoom, cols: document.querySelectorAll("#view .wcols > .wc").length || 1 }));
        if (t.fine) wrong.push("タッチの真似にしても any-pointer: fine のまま（マウスを外した場面になっていない）");
        if (t.z !== 0.875 || t.cols !== 3) wrong.push(`マウスを外すと、倍率か列の数が変わる: ${JSON.stringify(t)}`);
      }
      const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
      if (!ok) failed = true;
      console.log(`${ok ? "ok  " : "FAIL"} desk ${scene.name} 1440px${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
      await context.close();
    } finally {
      if (coarse) await browser.close();
    }
  });
  // スマホ（画面 412×915）は縦向きも横向きも 1 倍、タブレット（画面 1280×800）は縦向きも横向きも 0.875 倍。どれも指だけの画面（hasTouch）。
  // ウィンドウは画面いっぱいに開く。本文の大きさは吹き出しで測るので、会話の行のある場面（wide と同じ内容）で開く。
  // 列の数は縮めたあとの大きさで測る（タブレットの横向きは 1280px でドロワーを並べて 2 列、縦向きは 800px で 2 列でドロワーは重ねる。スマホの横向きは 915px で 2 列）
  const scene = wideScenes[0];
  for (const { name, width, height, z, cols } of [
    { name: "phone", width: 412, height: 915, z: 1, cols: 1 },
    { name: "phone", width: 915, height: 412, z: 1, cols: 2 },
    { name: "tablet", width: 800, height: 1280, z: 0.875, cols: 2 },
    { name: "tablet", width: 1280, height: 800, z: 0.875, cols: 2 },
  ]) job(`desk-${name}`, async (browser) => {
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page,{ scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    // コンソールが立ち上がらなければ、その場で FAIL にする
    const booted = await page.waitForSelector("#bhead .bpn", { timeout: 5000 }).then(() => true, () => false);
    if (!booted) {
      failed = true;
      console.log(`FAIL desk ${name} ${width}×${height} 盤が立ち上がらない（見出しの帯の名前が出ない）${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
      await context.close();
      return;
    }
    // 吹き出しがなければ、下の本文の大きさの確かめで FAIL にする
    await page.waitForSelector("#flow .bub", { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const bub = document.querySelector("#flow .bub");
      const z = document.documentElement.currentCSSZoom;
      return {
        screen: [screen.width, screen.height],
        large: document.documentElement.classList.contains("den-large"),
        z,
        body: bub && parseFloat(getComputedStyle(bub).fontSize) * z,
        cols: document.querySelectorAll("#view .wcols > .wc").length || 1,
        docked: document.documentElement.classList.contains("den-dock"),
      };
    });
    const wrong = [];
    if (m.screen.join("x") !== `${width}x${height}`) wrong.push(`画面の大きさが ${width}×${height} でない: ${m.screen.join("×")}`);
    if (m.large !== (z !== 1)) wrong.push(`html の den-large が${z !== 1 ? "付いていない" : "付いている"}`);
    if (m.z !== z) wrong.push(`盤の倍率が ${z} でない: ${m.z}`);
    if (m.body === null || Math.abs(m.body - 16 * z) > 0.01) wrong.push(`本文が ${16 * z}px 相当でない: ${m.body}`);
    if (m.cols !== cols) wrong.push(`${cols} 列でない: ${m.cols}`);
    // ドロワーを並べるのは、縮めたあとの大きさで 1140px（ドロワーの幅 + 2 列の幅）以上
    if (m.docked !== width * (1 / z) >= 1140) wrong.push(`ドロワーを${m.docked ? "並べている" : "並べていない"}`);
    await shoot(page, { name: `desk-${name}` });
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} desk ${name} ${width}×${height}${bad.length ? ` 横スクロール: ${bad.join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  });
  // HTTP サーバーのコンソール（/p/<id>）も、最初の描画からその倍率で描く（画面 1440×960 は 0.875 倍、スマホの 412×915 は 1 倍）。
  // コンソールの JS（/panel.js）を止めておき、head の script とコンソールの CSS だけで描いた形を確かめてから JS を通す。立ち上がった後も倍率は同じで、1440px は 3 列
  for (const { width, height, z, cols } of [
    { width: 1440, height: 960, z: 0.875, cols: 3 },
    { width: 412, height: 915, z: 1, cols: 1 },
  ]) job("desk-web", async (browser) => {
    const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
    try {
      const wrong = [];
      const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, hasTouch: width < 1200 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      await page.route("**/panel.js*", async (route) => { await held; await route.continue(); });
      await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "commit" });
      // コンソールの CSS が効くまで待つ（--large-zoom が読める）。コンソールの JS はまだ走っていない
      const first = await page
        .waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--large-zoom").trim() !== "" && !!document.getElementById("view"), null, { timeout: 5000 })
        .then(() => page.evaluate(() => ({ large: document.documentElement.classList.contains("den-large"), z: document.documentElement.currentCSSZoom, js: !!document.querySelector("#view #bhead .bpn") })), () => null);
      if (!first) wrong.push("盤の CSS が効かない");
      else {
        if (first.js) wrong.push("盤の JS を止めているのに、盤が描かれている");
        if (first.large !== (z !== 1)) wrong.push(`最初の描画で html の den-large が${z !== 1 ? "付いていない" : "付いている"}`);
        if (first.z !== z) wrong.push(`最初の描画の倍率が ${z} でない: ${first.z}`);
      }
      release();
      const booted = await page.waitForSelector("#bhead .bpn", { timeout: 5000 }).then(() => true, () => false);
      if (!booted) wrong.push("盤が立ち上がらない（見出しの帯の名前が出ない）");
      else {
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => ({ z: document.documentElement.currentCSSZoom, cols: document.querySelectorAll("#view .wcols > .wc").length || 1 }));
        if (after.z !== z) wrong.push(`立ち上がった後の倍率が ${z} でない: ${after.z}`);
        if (after.cols !== cols) wrong.push(`立ち上がった後に ${cols} 列でない: ${after.cols}`);
        await shoot(page, { name: "desk-web" });
      }
      const ok = errors.length === 0 && wrong.length === 0;
      if (!ok) failed = true;
      console.log(`${ok ? "ok  " : "FAIL"} desk ウェブの口 ${width}×${height}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
      await context.close();
    } finally {
      await web.close();
    }
  });
}

// 切り欠きのある端末（ホーム画面のアプリ、black-translucent）。safe-area を CDP で真似て、縦（390×844）と横（844×390）で撮る（web-notch-<幅>[-drawer|-zoom]）。
// 縦: 見出しのバー・見出し・ドロワー・詳細のペインの上端が safe-area-inset-top の下にあり、地の色が画面の一番上まで広がる。
// 横: 見出しのバーの「☰」、見出し、ログの行、フッター、ドロワー、詳細が safe-area-inset-left/right の内側にある
{
  const scene = scenes.find((s) => s.name === "zoom");
  for (const { width, height, insets } of [
    { width: 390, height: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
    { width: 844, height: 390, insets: { top: 0, bottom: 21, left: 47, right: 47 } },
  ]) job("web-notch", async (browser) => {
    const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
    const wrong = [];
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true });
    await context.addInitScript(colorHelper);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
    await page.waitForSelector("#flow .stream > li");
    await page.evaluate(() => document.fonts.ready);
    const name = { ...scene, name: "web-notch" };
    const at = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
      // 画面の一番上で、一番手前の色の付いた要素
      const top = document.elementsFromPoint(innerWidth / 2, 1).find((el) => getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)");
      return { menu: r("#drawerBtn"), name: r("#bhead .bpn"), pick: r("#bhead .bright > :last-child"), bar: r("#statusbar .tablist, #statusbar .sline .si:last-child"), row: r("#flow .stream > .ev .evopen"), topBg: top && getComputedStyle(top).backgroundColor, bg: window.__color("--bg"), topIs: top?.className };
    });
    if (at.menu.top < insets.top) wrong.push(`見出しの帯の「☰」の上端が safe-area の中にある: ${at.menu.top}`);
    if (at.name.top < insets.top) wrong.push(`見出しの帯の名前の上端が safe-area の中にある: ${at.name.top}`);
    if (at.topBg !== at.bg) wrong.push(`画面の一番上が地の色でない: ${at.topBg}（${at.topIs}）`);
    // 横（844px）はペインを並べる幅なので、フッターのタブのバーはなく、ステータスバーを置く
    for (const [what, box] of [["見出しの帯の「☰」", at.menu], ["見出しの帯の名前", at.name], ["見出しの帯の右端のボタン", at.pick], ["フッター", at.bar], ["ログの行", at.row]]) {
      if (box && (box.left < insets.left || box.right > width - insets.right)) wrong.push(`${what}が左右の safe-area にかかる: ${box.left}〜${box.right}`);
    }
    await shoot(page, name);
    wrong.push(...(await openDrawer(page)));
    await page.waitForTimeout(300); // 横から出てくる間を待つ
    const drawer = await page.evaluate(() => {
      const first = document.querySelector("#drawer > *").getBoundingClientRect();
      const menu = document.getElementById("drawerMenu").getBoundingClientRect();
      const row = document.querySelector("#dlist .row").getBoundingClientRect();
      return { top: first.top, left: menu.left, right: row.right };
    });
    if (drawer.top < insets.top) wrong.push(`ドロワーの上端が safe-area の中にある: ${drawer.top}`);
    if (drawer.left < insets.left) wrong.push(`ドロワーの「☰」が左の safe-area にかかる: ${drawer.left}`);
    if (drawer.right > width - insets.right) wrong.push(`ドロワーの行が右の safe-area にかかる: ${drawer.right}`);
    // ドロワーの「☰」は、本文の見出しのバーの「☰」と同じ位置
    if (Math.abs(drawer.left - at.menu.left) >= 1) wrong.push(`ドロワーの「☰」が帯の「☰」と同じ位置にない: ${drawer.left} / ${at.menu.left}`);
    await shoot(page, name, "drawer");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".drawer:not(.open)", { state: "attached" });
    await page.$eval(`#flow [data-zoom="${scene.zoom.row}"]`, (el) => el.click());
    await zoomReady(page);
    const z = await page.evaluate(() => ({ top: document.getElementById("zoomScroll").getBoundingClientRect().top, band: document.getElementById("bhead").getBoundingClientRect().bottom, sel: document.querySelector("#zoomScroll .zi.sel .zhd")?.getBoundingClientRect() ?? null }));
    if (z.top < insets.top || Math.abs(z.top - z.band) >= 1) wrong.push(`詳細の面が見出しの帯のすぐ下（safe-area の外）にない: ${z.top} / ${z.band}`);
    if (!z.sel || z.sel.left < insets.left || z.sel.right > width - insets.right) wrong.push(`詳細の押した項目が左右の safe-area にかかる: ${JSON.stringify(z.sel)}`);
    await shoot(page, name, "zoom");
    const bad = await overflow(page);
    const ok = bad.length === 0 && errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} web-notch ${width}×${height}${bad.length ? ` 横スクロール: ${[...new Set(bad)].join(", ")}` : ""}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    await web.close();
  });
}

// つながらないとき。コンソールを開いて service worker が付いたら den を止め、読み直すと「つながりません」のページを出す（web-offline-<明暗>-360）。
// 502 のときと、接続を受けたまま答えないとき（上限の後）も「つながりません」。den を立て直して「読み直す」を押すか、アプリに戻るとコンソールに戻る。service worker はコンソールのページを毎回 den から取り、キャッシュしない
{
  const scene = scenes.find((s) => s.name === "normal");
  for (const colorScheme of ["light", "dark"]) job(`web-offline-${colorScheme}`, async (browser) => {
    const wrong = [];
    // den を止めても、サーバーは閉じずにポートを持ったまま接続を切る（同時に撮るほかの仕事にポートを取られない）
    const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, colorScheme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const url = `${web.origin}/p/${encodeURIComponent(scene.scope)}`;
    await page.goto(url, { waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    await page.evaluate(() => navigator.serviceWorker.ready);
    // 付いた service worker の下で読み直しても、コンソールのページは den から取る
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("#bhead .bpn");
    if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) wrong.push("service worker が盤のページを受け持っていない");
    if (web.control.pages !== 2) wrong.push(`盤のページを den から取っていない（${web.control.pages} 回）`);
    const caches = await page.evaluate(() => caches.keys());
    if (caches.length) wrong.push(`キャッシュを持っている: ${caches.join(", ")}`);
    web.stop();
    await page.reload({ waitUntil: "load" });
    const offline = await page.evaluate(() => ({ title: document.querySelector("h1")?.textContent, retry: !!document.getElementById("retry") }));
    if (offline.title !== "つながりません" || !offline.retry) wrong.push(`届かないときに「つながりません」のページを出さない: ${JSON.stringify(offline)}`);
    await moveAway(page);
    await page.screenshot({ path: `${OUT}/web-offline-${colorScheme}-360.png` });
    // 届かないまま押しても、同じページのまま
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("届かないまま読み直すと、つながりませんのページが出ない");
    web.control.down = false;
    // den だけが止まり、tailscale serve が 502 を返すときも「つながりません」
    web.control.gateway = true;
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
    web.control.gateway = false;
    // 接続を受けたまま答えないときは、上限（8 秒）の後に「つながりません」
    web.control.silent = true;
    const asked = Date.now();
    // 上は遅いコンテナでも外れないよう余裕を持たせ、上限より前に出ないことだけを見る
    await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.click("#retry")]);
    const waited = Date.now() - asked;
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("答えないときに、つながりませんのページが出ない");
    if (waited < 7500) wrong.push(`答えないときに、上限（8 秒）より前に「つながりません」を出す（${waited}ms）`);
    web.control.silent = false;
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    await page.waitForSelector("#bhead .bpn", { timeout: 5000 }).catch(() => wrong.push("den を立て直して読み直しても、盤に戻らない"));
    // 「つながりません」のページは、アプリに戻ってページが見えたときにも読み直す（Wi-Fi のまま tailnet だけがつながり直すと online は来ない）
    web.control.gateway = true;
    await page.reload({ waitUntil: "load" });
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
    web.control.gateway = false;
    await Promise.all([page.waitForNavigation(), page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))]);
    await page.waitForSelector("#bhead .bpn", { timeout: 5000 }).catch(() => wrong.push("アプリに戻っても、盤に戻らない"));
    const ok = errors.length === 0 && wrong.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} web-offline-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    await web.close();
  });
}

// den のマイグレーションが止まったときのページ（shots-halt.mjs。#815）。手順の失敗と記録が古すぎるときを、明暗と 360px・1440px で撮る（halt-<failed|old>-<明暗>-<幅>）。
// failed の明るい画面では、コピーのボタンと、den が起動し直したらいつものコンソールに戻ることも確かめる。場面の名前は halt
for (const kind of ["failed", "old"]) for (const colorScheme of ["light", "dark"]) job(`halt-${kind}-${colorScheme}`, async (browser) => {
  if (!(await haltShots({ browser, out: OUT, kind, colorScheme, check: kind === "failed" && colorScheme === "light" }))) failed = true;
});
// 開いたままのコンソール。den が止まった状態で起動し直したら（つなぎ直した /api/events が 503 の halted）、読み直して止まったページに切り替わる。
// 止まった den が直って起動し直したら、止まったページからいつものコンソールに戻る
job("halt-open", async (browser) => {
  const scene = scenes.find((s) => s.name === "normal");
  const wrong = [];
  const web = await serveWeb({ scope: scene.scope, css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(scene.payloads) });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
  await page.waitForSelector("#bhead .bpn");
  // den が止まった状態で起動し直す（今の接続を切ってから、止まった den として答える）
  web.stop();
  web.control.halted = { ...HALTS.failed, mark: "m1" };
  web.control.down = false;
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "den の更新が止まっています", null, { timeout: 20000 }).catch(() => wrong.push("開いたままの盤が、止まったページに切り替わらない"));
  // 直って起動し直したら、いつものコンソールに戻る
  web.control.halted = null;
  await page.waitForSelector("#bhead .bpn", { timeout: 15000 }).catch(() => wrong.push("den が直っても、止まったページから盤に戻らない"));
  const ok = errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} halt-open${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  await web.close();
});

// リポジトリの画面（shots-repos.mjs）。360px・444px・883px・1440px の一覧・編集・メンバー・追加（クローンしている間も）・スキャンの結果。
// 保存とバックアップの画面（shots-store.mjs）。見本の Store0〜7 の 8 つの様子を 360px で、バックアップしている形を 1440px でも撮る。
// サポートの開き方（shots-support.mjs）。見本の SupOpen1〜7（ダイアログの動いている・オフ・待っている・開けなかった、2 つの画面の右上のボタン）を 360px と 1440px（オフのダイアログは暗い画面も）で撮る。
// コマンドフィルターの画面（shots-filter.mjs）。見本の Lf1〜Lf4・Lf7（カスタムフィルター）と Sf1〜Sf3（標準フィルター）を 444px で、開いた形と標準フィルターの一覧を 1440px でも撮る。
// 会議と共有のメモリの画面（shots-meeting.mjs）。見本の Mt1〜Mt5（メニュー・毎週・項目を開いた・手動・会議の間・オフにした後）を 444px で、毎週の形を 1440px でも撮る。
// 場面の時刻は読み込んだときに決まるので、並べる順は最後にする（先に撮ると、後の場面の相対時刻がずれる）。場面の名前は repos と store と logfilter と meeting と support
for (const width of REPO_WIDTHS) job("repos", async (browser) => {
  if (!(await repoShots({ browser, scene: scenes.find((s) => s.name === "normal"), pageOf, addStub, out: OUT, width }))) failed = true;
});
// リポジトリの画面のヘッダーの「⋯」の「ひと眠り（全員）」（#1074。shots-repos.mjs の napAllShots）。見本の Na1〜Na6 と同じ 444px と 1440px で撮る。場面の名前は nap-all
for (const width of NAP_ALL_WIDTHS) job("nap-all", async (browser) => {
  if (!(await napAllShots({ browser, scene: scenes.find((s) => s.name === "liaison-support"), pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of STORE_WIDTHS) job("store", async (browser) => {
  if (!(await storeShots({ browser, scene: scenes.find((s) => s.name === "normal"), pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of FILTER_WIDTHS) job("logfilter", async (browser) => {
  if (!(await filterShots({ browser, scene: scenes.find((s) => s.name === "normal"), pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of MEETING_WIDTHS) job("meeting", async (browser) => {
  if (!(await meetingShots({ browser, scene: scenes.find((s) => s.name === "normal"), pageOf, addStub, out: OUT, width }))) failed = true;
});
// レポートの画面（shots-report.mjs）。見本の Rp7〜Rp11（一覧・中身・月の絞り込み）を 444px・883px・1440px で撮る。場面の名前は report
for (const width of REPORT_WIDTHS) job("report", async (browser) => {
  if (!(await reportShots({ browser, scene: scenes.find((s) => s.name === "normal"), pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const run of SUPPORT_RUNS) job("support", async (browser) => {
  if (!(await supportShots({ browser, scene: scenes.find((s) => s.name === "liaison-support"), pageOf, addStub, out: OUT, run }))) failed = true;
});
// インボックスの画面のベルから開く「通知」のシート（#1083。shots-notify.mjs）。見本の Wp1〜Wp3（444px のオフ・オン、1440px のダイアログ）を撮る。場面の名前は notify
for (const width of NOTIFY_WIDTHS) job("notify", async (browser) => {
  if (!(await notifyShots({ browser, scene: inboxScenes.find((s) => !s.colorScheme), pageOf, addStub, out: OUT, width }))) failed = true;
});
// ガイド（docs/guide/）の画像（#677・#689。shots-guide.mjs）。PC の幅（1440px）の明るい画面で guide-<ページ>.png に撮る。場面の名前は guide
for (const scene of guideScenes) job(scene.name, async (browser) => {
  if (!(await guideShot({ browser, scene, pageOf, addStub, out: OUT }))) failed = true;
});
job("guide-home", async (browser) => {
  if (!(await guideHome({ browser, origin: SITE.origin, out: OUT }))) failed = true;
});
// 書き出し（#632。shots-mock.mjs）の場面。360px・700px・1440px を明暗で mock-<場面>-<幅>-<明暗>.png に撮る。--mocks なら狭い幅と広い幅の DOM を
// docs/spec/mocks/ に HTML で書き出して、撮った画像と比べる。場面の名前は mock。引数なしの just shots では撮らず、--mocks か、名前で mock を選んだときだけ撮る
if (ARGS.mocks || ARGS.names.some((n) => n.startsWith("mock"))) {
  for (const scene of mockScenes) job(`mock-${scene.name}`, async (browser) => {
    if (!(await mockShot({ browser, scene, origin: SITE.origin, addStub, out: OUT, write: ARGS.mocks }))) failed = true;
  });
}
// コンソールのホーム（#624。shots-home.mjs）。見本の Tl1〜Tl4 と同じ 1440px・883px・444px（タイムラインと issue の列）を暗い画面で撮る。場面の名前は home
for (const size of HOME_SIZES) job("home", async (browser) => {
  if (!(await homeShots({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
for (const size of HOME_VARIANTS) job("home", async (browser) => {
  if (!(await homeVariant({ browser, origin: SITE.origin, size }))) failed = true;
});
// 1 列のホームのタイムラインを左へ払っている途中（#663。見本の Sw1）。最初のオンラインの人格の名前がのぞく
for (const size of HOME_SWIPE_SIZES) job("home", async (browser) => {
  if (!(await homeSwipe({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// タイムラインの記録の行と吹き出しを押して、その人格のページで詳細を開く場面（#696）。1 列と 3 列で、押す前・詳細・戻った後を撮る
for (const size of HOME_OPEN_SIZES) job("home-open", async (browser) => {
  if (!(await homeOpen({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 送り主・宛先の名前が長い場面（#635）
for (const size of HOME_SIZES) job("home", async (browser) => {
  if (!(await homeLong({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// den の外（連絡係、ほかのエージェント）から届いたメッセージの場面（#640。連絡係のメッセージは受け手の段の行。#1103）
for (const size of HOME_SIZES) job("home-outside", async (browser) => {
  if (!(await homeOutside({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// オフラインの人格の記録と、人格の質問のカードの場面（#656）
for (const size of HOME_SIZES) job("home-questions", async (browser) => {
  if (!(await homeQuestions({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 質問・承認・連絡のカードを並べたホーム（#1070。見本は Ib4）
for (const size of HOME_SIZES) job("home-kinds", async (browser) => {
  if (!(await homeKinds({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 対応中の後ろに直近に閉じた issue を並べる場面（#657）。対応中 1 件と閉じた 3 件、対応中 0 件と閉じた 3 件
for (const size of HOME_CLOSED_SIZES) job("home", async (browser) => {
  if (!(await homeClosed({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 着手した PR の列を issue の列と混ぜて並べる場面（#725）。ドラフト・open・マージした・閉じた PR
for (const size of HOME_SIZES) job("home-pulls", async (browser) => {
  if (!(await homePulls({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// カードの PR の行に、マージ先がデフォルトブランチ以外の PR だけ「→ <ブランチ名>」のバッジを出す場面（#734）
for (const size of HOME_SIZES) job("home-base", async (browser) => {
  if (!(await homeBase({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 要約がまだないメッセージを、タイムラインの吹き出しと issue の列で点 3 つの明滅にする場面（#740）
for (const size of HOME_SIZES) job("home-pending", async (browser) => {
  if (!(await homePending({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// サブエージェントの記録の行頭のマークと、結果の要約の行の場面（#811）。見本はキャンバスのサブエージェントの段の Sa3（444）・Sa4（1440 の暗い画面）
for (const size of HOME_SUBAGENT_SIZES) job("home-subagent", async (browser) => {
  if (!(await homeSubagent({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// issue の列の PR の枠の右に、マージ権を付け外しするスイッチを置く場面（#1022）。見本はキャンバスの「ホームのマージ権」の Hm22〜Hm25・Hm29・Hm30
for (const size of HOME_MERGE_SIZES) job("home-merge", async (browser) => {
  if (!(await homeMerge({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});

// --list は、場面の名前を 1 行に 1 つずつ並べた順に出して終える（場面の名前を渡せば、それに合う名前だけ）
if (ARGS.list) {
  const shown = new Set(jobs.map((j) => j.name).filter((name) => !ARGS.names.length || ARGS.names.some((n) => name.startsWith(n))));
  for (const name of shown) console.log(name);
  await SITE.close();
  process.exit(0);
}
const picked = ARGS.names.length ? jobs.filter((j) => ARGS.names.some((n) => j.name.startsWith(n))) : jobs;
const missed = ARGS.names.filter((n) => !jobs.some((j) => j.name.startsWith(n)));
if (missed.length) {
  console.error(`撮る場面が見つからない: ${missed.join(", ")}（場面の名前: ${[...new Set(jobs.map((j) => j.name))].join(", ")}）`);
  await SITE.close();
  process.exit(2);
}
// 書き出しでは、先に一覧のページとまとめたコンソールの CSS（console.css）を書く
if (ARGS.mocks) {
  const browser = await chromium.launch();
  if (!(await writeMockIndex(browser, ASSETS.css))) failed = true;
  await browser.close();
}
await runJobs(picked, ARGS.jobs);
// 書き出した後は、一覧のページからどの場面も開けるかを確かめる
if (ARGS.mocks) {
  const browser = await chromium.launch();
  if (!(await checkMockIndex(browser))) failed = true;
  await browser.close();
}
await finish(picked.length);

/**
 * 仕事を size 個のブラウザで同時に撮る。ブラウザは手の空いた順に次の仕事を取り、仕事ごとに新しい context を開く。
 * 仕事の console.log は仕事ごとに貯め、並べた順に出す（先の仕事が終わるまで、後の仕事の結果は出さない）。
 * 仕事が投げたら FAIL にして、残りの仕事を続ける（落ちたブラウザは起動し直す）。
 */
async function runJobs(list, size) {
  const store = new AsyncLocalStorage();
  const print = console.log.bind(console);
  console.log = (...args) => {
    const lines = store.getStore();
    if (lines) lines.push(format(...args));
    else print(...args);
  };
  const done = [];
  let next = 0;
  let shown = 0;
  const flush = () => {
    for (; shown < list.length && done[shown]; shown++) for (const line of done[shown]) print(line);
  };
  const worker = async () => {
    let browser = null;
    try {
      while (next < list.length) {
        const i = next++;
        const lines = [];
        try {
          if (!browser?.isConnected()) browser = touchFirst(await chromium.launch());
          await store.run(lines, () => list[i].run(browser));
        } catch (error) {
          failed = true;
          lines.push(`FAIL ${list[i].name} 撮る途中で止まった: ${error?.stack ?? error}`);
        }
        done[i] = lines;
        flush();
      }
    } finally {
      await browser?.close();
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, worker));
  console.log = print;
}

/**
 * 書いたファイルをマウントの所有者に渡す。root で動いたときだけ渡す（root でなければ、書いたファイルはもう自分のもので、ほかの人には渡せない）。
 * 持ち主が同じなら飛ばす。
 */
async function own(path, { uid, gid }) {
  if (process.getuid?.() !== 0) return;
  const now = await stat(path);
  if (now.uid !== uid || now.gid !== gid) await chown(path, uid, gid);
}

/** 片付け、画像をマウントの所有者に渡し、かかった時間と撮った枚数を出して終える。 */
async function finish(count) {
  await SITE.close();
  const owner = await stat(".");
  await own(OUT, owner);
  let shots = 0;
  for (const name of await readdir(OUT)) {
    const path = `${OUT}/${name}`;
    await own(path, owner);
    if (name.endsWith(".png") && (await stat(path)).mtimeMs >= STARTED) shots++;
  }
  if (ARGS.mocks) {
    await own(MOCK_DIR, owner);
    for (const name of await readdir(MOCK_DIR)) await own(`${MOCK_DIR}/${name}`, owner);
    console.log(`書き出し: ${MOCK_DIR}`);
  }
  const sec = Math.round((Date.now() - STARTED) / 1000);
  console.log(`画像: ${OUT}（${shots} 枚、${count} の仕事を同時に ${Math.min(ARGS.jobs, count)}、${Math.floor(sec / 60)} 分 ${sec % 60} 秒）`);
  process.exit(failed ? 1 : 0);
}
