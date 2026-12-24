/** ブラウザの中で動く代用品の den。コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中で答える（fake-den.mjs の __installDen）。 */
export function stub({ scope, payloads, storage, client }) {
  // まとめた JS（dist/console.js）はバージョンを入れないので、場面のバージョンをコンソールのバージョンにする
  if (client) window.DEN_BUILD = client;
  for (const [k, v] of Object.entries(storage ?? {})) localStorage.setItem(k, JSON.stringify(v));
  const repo = scope.split("--")[0];
  const noWork = { repo, repo_full: `example/${repo}`, issues_at: null, pulls_at: null, issues: [], pulls: [] };
  const STARTED_AT = 1_000;
  // 一覧のリビジョン。人格か、一覧に添えるリビジョンが変わるたびに増やす
  let rev = 100;
  // den の側の受け入れた issue と、list_work のリビジョン。accept_issue で変わる
  const accepted = new Set();
  let workRev = payloads.work?.work_rev ?? 1;
  // ホームのリビジョン（SSE の home）。イシューのログの記録が増えたら上げ、ログを読み直させる
  let homeRev = 1;
  // GitHub の側で立ち、den がまだ問い合わせていない issue（__addIssue）
  const pendingIssues = [];
  const withMerge = (p) => p && { ...structuredClone(p), merge: { mode: "none", issues: [], rev: 100, ...p.merge } };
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
      return {
        seq: talkSeq(m, events), at: m.at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den",
        ...(m.from_persona ? { from_persona: m.from_persona } : {}), ...(m.to_persona ? { to_persona: m.to_persona } : {}),
        ...(m.peer_name ? (sent ? { to_name: m.peer_name } : { from_name: m.peer_name }) : {}),
        body: m.body ?? events.find((e) => e.seq === m.sent_seq || e.seq === m.received_seq)?.body ?? m.digest ?? "",
        ...(m.digest ? { digest: m.digest } : {}), ...(m.flagged_at ? { flagged_at: m.flagged_at } : {}), flaggable: m.flaggable !== false,
      };
    });
    const seqs = new Set(talks.map((e) => e.seq));
    // den と同じく新しい順（seq の大きい順）に並べる
    return [...events.filter((e) => !seqs.has(e.seq)), ...talks].sort((a, b) => b.seq - a.seq);
  };
  const payloadOf = (tool, input) => {
    // den の記録の範囲は、場面の記録から決める（den は get_persona にいつも付ける）。会話は人格の記録の並びに混ぜる
    if (tool === "get_persona") {
      const own = withMerge(payloads.personas.find((x) => x.id === input.id));
      if (!own) return own;
      const p = { ...own, events: withTalks(own.id, own.events ?? []) };
      const seqs = p.events.map((e) => e.seq);
      const range = { oldest: seqs.length ? Math.min(...seqs) : null, newest: seqs.length ? Math.max(...seqs) : null };
      // after・before・oldest_first・limit で絞る（詳細のタイムラインが押した記録の前後を読む）。何も付けなければ全部
      if (input.after === undefined && input.before === undefined && input.until_at === undefined && !input.oldest_first && !input.events_only) return { ...p, events_range: range };
      const matched = p.events
        .filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before) && (input.until_at === undefined || e.at <= input.until_at))
        // at_order なら at の新しい順（同じ at なら seq の大きい順）
        .sort((a, b) => (input.oldest_first ? a.seq - b.seq : input.at_order ? b.at - a.at || b.seq - a.seq : b.seq - a.seq));
      // limit は返す件数（既定 100）
      const limit = input.limit ?? 100;
      const page = { events: matched.slice(0, limit), events_more: matched.length > limit, events_range: range };
      // events_only なら、id と記録のフィールドだけ
      return input.events_only ? { id: p.id, ...page, versions: { events: range.newest ?? 0 } } : { ...p, ...page };
    }
    // リポジトリ 1 つ分の記録。場面の team（リポジトリの短縮名 → 記録。新しい順）から返す
    if (tool === "list_repo_timeline") {
      const all = payloads.team?.[input.repo] ?? [];
      const matched = all.filter((e) => input.before === undefined || e.seq < input.before);
      const limit = input.limit ?? 100;
      return { repo: input.repo, events: matched.slice(0, limit), more: matched.length > limit, versions: { started: STARTED_AT, events: all[0]?.seq ?? 0, event_edits: 0 } };
    }
    // 受け入れた issue（accept_issue）は「外から」と「要検討」を外し、リビジョン（work_rev）を付ける
    if (tool === "list_work") {
      if (!payloads.work || !accepted.size) return payloads.work ?? noWork;
      return { ...payloads.work, work_rev: workRev, issues: payloads.work.issues.map((i) => (accepted.has(i.number) ? { ...i, external: false, later: false } : i)) };
    }
    // issue か PR の本文（get_issue）。本文は場面の bodies（番号 → GitHub が描いた HTML。コンソールは body_html を出す）。false なら GitHub で引けなかった。ない番号は invalid。
    // 「完了」の issue の PR（一覧にない PR）は、番号だけ分かるので、タイトルを「PR #<番号>」にする
    if (tool === "get_issue") {
      const shut = (payloads.closed ?? []).find((x) => x.number === input.issue) ?? (payloads.logs?.[input.issue] && { ...payloads.logs[input.issue], number: input.issue });
      const pr = [...(payloads.work?.pulls ?? []), ...(payloads.work?.closed_pulls ?? [])].find((x) => x.number === input.issue);
      const held = (payloads.closed ?? []).flatMap((x) => x.pulls ?? []).find((x) => x.number === input.issue);
      const i = (payloads.work?.issues ?? []).find((x) => x.number === input.issue) ?? (pr && { ...pr, kind: "pull" })
        ?? (shut && { ...shut, state: "closed", updated_at: shut.closed_at, url: null })
        ?? (held && { number: held.number, kind: "pull", title: `PR #${held.number}`, state: held.state === "merged" ? "merged" : "closed", url: held.url ?? null });
      if (!i) throw { code: "invalid", message: `#${input.issue} は issue でも PR でもありません` };
      const body = payloads.bodies?.[input.issue];
      if (body === false) throw { code: "github_failed", message: "GitHub で引けませんでした" };
      const kind = i.kind === "pull" ? "pull" : "issue";
      return { number: i.number, kind, title: i.title, body: "", body_html: body ?? "", state: i.state === "open" || i.state === undefined ? "open" : kind === "pull" && i.state === "merged" ? "merged" : "closed", labels: i.labels ?? [], author: i.author ?? "example-bot", created_at: i.updated_at ?? null, updated_at: i.updated_at ?? null, url: i.url };
    }
    // 閉じた issue と、issue のない閉じた PR（形は src/desk/issue-desk.ts の closedIssues と同じ）。場面の closed（新しい順）を before の続きから返す
    if (tool === "list_closed_issues") {
      const rest = (payloads.closed ?? []).filter((i) => input.before === undefined || i.closed_at < input.before || (i.closed_at === input.before && i.number < input.before_number));
      const limit = input.limit ?? 10;
      return { repo: input.repo, repo_full: `example/${input.repo}`, work_rev: workRev, issues: rest.slice(0, limit), more: rest.length > limit };
    }
    // 番号で引いたイシュー 1 件（形は src/desk/issue-desk.ts の issueLog と同じ）。場面の logs（番号 → list_working_issues の 1 件の形）を先に、なければ issues から返す
    if (tool === "get_issue_log") {
      const found = payloads.logs?.[input.issue] ?? (payloads.issues ?? []).find((x) => x.repo === input.repo && x.issue === input.issue);
      const row = [...(payloads.work?.issues ?? []), ...(payloads.work?.pulls ?? []), ...(payloads.closed ?? [])].find((x) => x.number === input.issue);
      if (!found && !row) throw { code: "not_found", message: `#${input.issue} が見つかりません` };
      const item = found ?? { repo: input.repo, repo_full: `example/${input.repo}`, issue: input.issue, kind: row.kind ?? "issue", title: row.title, url: row.url ?? null, owner: row.owner ?? null, working: [], closed_at: row.closed_at ?? null, state_reason: row.state_reason ?? null, pull_state: row.pull_state ?? null, pulls: row.pulls ?? [], ...(row.kind !== "issue" && row.branch ? { branch: row.branch } : {}), events: [], questions: [], findings: [] };
      // 閉じる PR は、場面の項目になければ list_work の PR から
      const closing = [...(payloads.work?.pulls ?? []), ...(payloads.work?.closed_pulls ?? [])].filter((p) => p.closes.some((c) => c.number === input.issue)).sort((a, b) => a.number - b.number);
      const pulls = item.pulls.length ? item.pulls : closing.map(({ number, state, url, branch }) => ({ number, state, url, branch }));
      const matched = item.events.filter((e) => input.before === undefined || e.seq < input.before);
      const limit = input.limit ?? 20;
      return { ...item, pulls, events: matched.slice(0, limit), events_more: matched.length > limit };
    }
    // レビューの指摘（形は src/desk/question-desk.ts の listFindings と同じ）。pr を付ければ、その PR の回だけ
    if (tool === "list_findings") {
      const rounds = (payloads.findings ?? {})[input.issue] ?? [];
      return { repo: input.repo, repo_full: `example/${input.repo}`, issue: input.issue, rounds: rounds.filter((r) => input.pr === undefined || r.pr === input.pr), findings_rev: payloads.daemon.findings_rev?.[input.repo] ?? 0 };
    }
    // 人格から利用者への質問（形は src/desk/question-desk.ts の listQuestions と同じ）。repo の人格ごとに番号の順。repo を省けば全リポジトリ、waiting なら答えを待つものだけ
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
    return { ...payloads, daemon: { ...payloads.daemon, started_at: STARTED_AT }, personas: payloads.personas.map(withMerge) };
  };
  // サインインし直し（形は src/desk/signin-desk.ts の getSignin と同じ）。場面の signin（profile・stage・stage_expires_at・state・expires_at・fail）から始め、
  // start_signin で承認を待ち（url は SIGNIN_URL、local_url は SIGNIN_LOCAL_URL。noLocal なら null）、send_signin_code で、fail なら失敗、でなければ済む（期限は expires_at）。コードの形は den と同じに確かめる
  const SIGNIN_URL = "https://claude.ai/oauth/authorize?code=true&state=fake";
  const SIGNIN_LOCAL_URL = "https://claude.ai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&state=fake";
  const sg = payloads.signin ?? null;
  let signin = sg && { profile: sg.profile, state: sg.state ?? "idle", url: sg.state === "waiting" ? SIGNIN_URL : null, local_url: sg.state === "waiting" && !sg.noLocal ? SIGNIN_LOCAL_URL : null, expires_at: sg.state === "done" ? sg.expires_at : null, error: sg.state === "failed" ? sg.error : null, stage: sg.stage ?? null, stage_expires_at: sg.stage_expires_at ?? null };
  const signinCall = (tool, input) => {
    if (!signin || input.profile !== signin.profile) throw { code: "not_found", message: `プロファイルが見つかりません: ${input.profile}` };
    if (tool === "start_signin" && !["starting", "waiting", "checking"].includes(signin.state)) signin = { ...signin, state: "waiting", url: SIGNIN_URL, local_url: sg.noLocal ? null : SIGNIN_LOCAL_URL, expires_at: null, error: null };
    if (tool === "send_signin_code") {
      if (!/^[A-Za-z0-9_-]{8,512}#[A-Za-z0-9_-]{8,512}$/.test(String(input.code ?? "").trim())) throw { code: "invalid", message: "code はサインインのコード（<code>#<state>）です" };
      if (signin.state !== "waiting") throw { code: "conflict", message: "承認を待っているサインインがありません" };
      signin = sg.fail ? { ...signin, state: "failed", error: "コードが合いませんでした。" } : { ...signin, state: "done", expires_at: sg.expires_at };
    }
    return structuredClone(signin);
  };
  // コンソールが呼んだツール（{ tool, input }）と、den が送った通知（{ tool: "push:<通知>" }）、つないだ SSE（{ tool: "events" }）
  window.__calls = [];
  const notify = () => setTimeout(() => window.__push({ force: true }), 0);
  // den が変わったことを知らせる（変わっていなくても、一覧と記録を送り直す）
  window.__poll = () => notify();
  // 閉じた issue が開き直された。「完了」の一覧から外し、issue と PR のリビジョンを上げて知らせる
  window.__reopen = (n) => {
    payloads.closed = payloads.closed.filter((i) => i.number !== n);
    workRev += 1;
    payloads.work = { ...payloads.work, work_rev: workRev };
    notify();
  };
  // GitHub の側で本文が書き換えられた（次の get_issue から返す）。番号 → 描いた HTML
  window.__setBody = (n, html) => {
    payloads.bodies = { ...payloads.bodies, [n]: html };
  };
  // GitHub の側で issue が立った（den は問い合わせ直すまで知らない。次の refresh_work から返す）
  window.__addIssue = (issue) => {
    pendingIssues.push(issue);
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
  // 人格が set_finding で指摘を替えた形にする（ref の指摘に patch を当て、指摘のリビジョンと一覧のリビジョンを上げて知らせる）
  window.__setFinding = (ref, patch) => {
    for (const rounds of Object.values(payloads.findings ?? {})) for (const r of rounds) for (const f of r.findings) if (f.ref === ref) Object.assign(f, patch);
    const revs = payloads.daemon.findings_rev ?? {};
    payloads.daemon.findings_rev = { ...revs, [repo]: (revs[repo] ?? 0) + 1 };
    rev += 1;
    notify();
  };
  // コンソールは本物のインターフェース（console/web-port.js）で、ページの中の代用品の den を呼ぶ（fake-den.mjs）。den は操作の後に変わった内容を送る
  const newest = () => Math.max(0, ...(payloads.team?.[repo] ?? []).map((e) => e.seq));
  window.__installDen({
    beat: 1000,
    log: (entry) => window.__calls.push(entry),
    read: (tool, input) => structuredClone(payloadOf(tool, input)),
    home: () => ({ events: homeRev }),
    versions: () => ({ started: STARTED_AT, personas: rev, events: newest(), event_edits: 0, work: workRev }),
    async call(tool, input) {
      window.__calls.push({ tool, input });
      // 答えを遅らせるツール（__slow。ツール → ms）と、失敗させるツール（__fail。ツール → true）。引いて読み直す確かめ（#1430）で、読んでいる形を撮り、読めなかったときを見る
      const slow = window.__slow?.[tool];
      if (slow) await new Promise((r) => setTimeout(r, slow));
      if (window.__fail?.[tool]) throw { code: "github_failed", message: "GitHub から取得できませんでした" };
      // 一覧を GitHub から問い合わせ直す（refresh_work）。GitHub の側で立った issue（__addIssue）を足し、list_work のリビジョンを上げて、同じ形で返す
      if (tool === "refresh_work") {
        workRev += 1;
        const was = payloads.work ?? noWork;
        payloads.work = { ...was, issues: [...was.issues, ...pendingIssues.splice(0)], work_rev: workRev };
        return payloadOf("list_work", input);
      }
      // コンソールのひと眠り（全員）（ask_nap_all）。セッションのあるオンラインと接続中の人格には今すぐ頼み、セッションのあるオフラインの人格には取っておく（nap_held）。形は src/desk/nap-desk.ts の askNapAll と同じ
      if (tool === "ask_nap_all") {
        const has = payloads.personas.filter((p) => p.session_id);
        const now = has.filter((p) => p.state === "online" || p.state === "starting").length;
        const later = has.filter((p) => p.state === "offline");
        for (const p of later) p.nap_held = true;
        rev += 1;
        notify();
        return { now, later: later.length };
      }
      // accept_issue は受け入れて list_work のリビジョンを上げ、set_later と同じ形で返す
      if (tool === "accept_issue") {
        accepted.add(input.issue);
        workRev += 1;
        notify();
        return { repo: payloads.work?.repo ?? "den", repo_full: payloads.work?.repo_full ?? "example/den", issue: input.issue, later: false, work_rev: workRev };
      }
      // issue か PR の受け持ちを替え、リビジョンを上げる（stop_issue・advance_issue）
      const own = (was, patch) => {
        workRev += 1;
        rev += 1;
        const swap = (rows) => rows.map((i) => (i === was ? { ...i, ...patch } : i));
        payloads.work = { ...payloads.work, work_rev: workRev, issues: swap(payloads.work.issues), pulls: swap(payloads.work.pulls) };
      };
      const itemOf = (n) => [...(payloads.work?.issues ?? []), ...(payloads.work?.pulls ?? [])].find((i) => i.number === n);
      // コンソールの「キュー」（advance_issue）。人格のキューの末尾に入れて知らせる。形は src/desk/queue-desk.ts の advanceIssue と同じ
      if (tool === "advance_issue") {
        const was = itemOf(input.issue);
        if (!was || was.owner) throw { code: "conflict", message: `#${input.issue} はもうキューにあります` };
        const p = payloads.personas.find((x) => x.id === input.persona);
        const persona = { id: p.id, name: p.role ? `${p.display_name}/${p.role}` : p.display_name };
        const position = [...payloads.work.issues, ...payloads.work.pulls].filter((i) => i.owner?.id === p.id).length + 1;
        own(was, { owner: persona, position, working: [] });
        notify();
        return { repo: input.repo, repo_full: payloads.work.repo_full, issue: input.issue, persona, position, work_rev: workRev };
      }
      // コンソールの「停止」（stop_issue。#1451）。受け持ちと対応中とその番号のマージ権を外し、ログに「#n を停止した」を足して、リビジョンを上げて知らせる。形は src/desk/queue-desk.ts の stopIssue と同じ
      if (tool === "stop_issue") {
        const was = itemOf(input.issue);
        if (!was?.owner) throw { code: "conflict", message: `#${input.issue} はどのキューにもありません` };
        own(was, { owner: null, position: null, working: [] });
        for (const p of payloads.personas) {
          if (p.repo !== input.repo || p.merge?.mode !== "issues" || !p.merge.issues.includes(input.issue)) continue;
          const issues = p.merge.issues.filter((n) => n !== input.issue);
          p.merge = { mode: issues.length ? "issues" : "none", issues, rev: (p.merge.rev ?? 100) + 1 };
        }
        const log = payloads.logs?.[input.issue];
        if (log) {
          const seq = Math.max(0, ...log.events.map((e) => e.seq)) + 1;
          const event = { seq, at: Date.now(), kind: "den", text: `#${input.issue} を停止した`, tags: ["den"], url: was.url, scope: "repo", repo: input.repo, persona: null, persona_name: null };
          payloads.logs = { ...payloads.logs, [input.issue]: { ...log, owner: null, working: [], events: [event, ...log.events] } };
          homeRev += 1;
        }
        notify();
        return { repo: input.repo, repo_full: payloads.work.repo_full, issue: input.issue, persona: { id: was.owner.id, name: was.owner.name }, work_rev: workRev };
      }
      // 緊急停止と再開（emergency_stop・emergency_resume。#1337）。停止中のリポジトリ（daemon.emergency_stops）を替え、止めるときはマージ権を外し、リポジトリの記録を足して知らせる。形は src/desk/emergency-desk.ts の emergencyStop・emergencyResume と同じ
      if (tool === "emergency_stop" || tool === "emergency_resume") {
        const stopped = tool === "emergency_stop";
        const on = payloads.personas.filter((p) => p.repo === input.repo && p.state !== "offline");
        if (stopped && !on.length) throw { code: "conflict", message: `${input.repo} にはオンラインの人格がいません` };
        const rest = (payloads.daemon.emergency_stops ?? []).filter((name) => name !== input.repo);
        payloads.daemon = { ...payloads.daemon, emergency_stops: stopped ? [...rest, input.repo] : rest };
        if (stopped) for (const p of on) p.merge = { mode: "none", issues: [], rev: (p.merge?.rev ?? 0) + 1 };
        const team = payloads.team?.[input.repo];
        if (team) {
          const event = { seq: Math.max(0, ...team.map((e) => e.seq)) + 1, at: Date.now(), kind: "den", text: stopped ? "緊急停止した" : "緊急停止から再開した", tags: ["den", "important"], url: null, scope: "repo", repo: input.repo, persona: null, persona_name: null };
          payloads.team = { ...payloads.team, [input.repo]: [event, ...team] };
        }
        rev += 1;
        notify();
        return { repo: input.repo, repo_full: `example/${input.repo}`, stopped, ...(stopped ? { personas: on.map((p) => ({ id: p.id, name: p.display_name })), failed: [] } : {}) };
      }
      // 見送りの指摘を採用か別イシューに替える（#1416・#1443。形は src/desk/question-desk.ts の changeDeclined と同じ）。知らせる人格は、この場面ではメイン（回を記録した人格を持たない）。
      // PR の状態は見ない（den は open でない PR の指摘を採用に替えない）。替えたら指摘のリビジョンと一覧のリビジョンを上げて知らせる（イシューの詳細が指摘を読み直す）
      if (tool === "accept_finding" || tool === "split_finding") {
        const entry = Object.entries(payloads.findings ?? {}).find(([, rounds]) => rounds.some((r) => r.findings.some((f) => f.ref === input.finding)));
        const f = entry?.[1].flatMap((r) => r.findings).find((x) => x.ref === input.finding);
        if (!entry || !f) throw { code: "not_found", message: `${input.finding} の指摘はありません` };
        if (f.state !== "declined") throw { code: "conflict", message: `${input.finding} は見送りの指摘ではありません` };
        const main = payloads.personas.find((p) => p.repo === input.repo && !p.role);
        const persona = { id: main.id, name: `${main.emoji} ${main.display_name}` };
        const [state, word] = tool === "split_finding" ? ["split", "別イシュー"] : ["accepted", "採用"];
        Object.assign(f, { state, reason: `見送りから${word}に替えました。${persona.name} に知らせました`, split_to: null, updated_at: Date.now() });
        const revs = payloads.daemon.findings_rev ?? {};
        payloads.daemon.findings_rev = { ...revs, [input.repo]: (revs[input.repo] ?? 0) + 1 };
        rev += 1;
        notify();
        return { repo: input.repo, repo_full: `example/${input.repo}`, issue: Number(entry[0]), finding: structuredClone(f), findings_rev: payloads.daemon.findings_rev[input.repo], persona };
      }
      if (tool === "get_signin" || tool === "start_signin" || tool === "send_signin_code") return signinCall(tool, input);
      // 設定の「アカウント」の画面のプロファイル（形は src/desk/signin-desk.ts の listSignins と同じ）。場面の signins（なければ空）
      if (tool === "list_signins") return { profiles: structuredClone(payloads.signins ?? []) };
      const payload = payloadOf(tool, input);
      if (["turn_on", "turn_off", "retire", "split"].includes(tool)) notify();
      return payload;
    },
  });
}
