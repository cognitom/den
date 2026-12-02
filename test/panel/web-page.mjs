// コンソールを HTTP サーバーのページ（/p/<id>）として開く。den のサイトの代わりに、手元（127.0.0.1）に HTTP のサーバーを立てて答え、外にはつながない。
// コンソールのページと /sw.js・/sw-register.js は、den と同じく src/site-page.ts から作る。/api/<ツールの名前> は answer で答え、/logout の POST は logouts に残す。
// /api/events（SSE）は、つないだら hello と answer の今の一覧・詳細・issue と PR（コンソールがリビジョンを持っていなければ）を送り、あとは control.beat ごとに合図を送る。
import { createServer } from "node:http";
import { haltPage, panelDocument, panelScript, SERVICE_WORKER, SW_REGISTER } from "../../src/site-page.ts";
import { zoomQueries } from "../../panel/zoom.js";

/**
 * den のサイトの代わりを立てる。
 * @param {{ css: string, js: string, answer: (tool: string, input: object) => unknown, port?: number }} options
 *   コンソールのページは、/p/<id> のどの id でも、その id の人格のコンソールとして配る。
 *   answer が投げたら、その code で 400 を返す（ツールの失敗）。port を渡せばそのポートで待ち受ける（止めて立て直すときに同じ Origin にする）。
 * @returns {Promise<{ origin: string, logouts: { origin: string | null }[], control: { status: number | "drop", delay: number, loggedIn: boolean, pages: number, gateway: boolean, silent: boolean }, close: () => Promise<void> }>}
 *   control.pages はコンソールのページを配った回数。control.gateway が true の間は、den が止まって tailscale serve だけが答えるときと同じく、すべてに 502 を返す。
 *   control.silent が true の間は、接続を受けたまま何も返さない（途中の入口が答えないとき）。
 *   control.down が true の間は、den が止まったときと同じく、つないだ接続を何も返さずに切る（ポートは手放さないので、同時に走るほかのサーバーに取られない）。
 *   止めるときは stop() で、今の接続（/api/events など）も切る。control.down を false に戻すと、また答える。
 *   control.status は /logout の答え。303 ならログインを消してログインの画面へ移す。"drop" ならログインを消してから、読めない答えで接続を切る（den には届いたが答えが返らない）。
 *   control.delay は /logout に答えるまでの ms。control.loggedIn が false の間は、コンソールのページはログインの画面へ移し、/api は 401。
 *   control.halted に { request, url, mark } を入れている間は、マイグレーションが止まった den と同じく、コンソールのページの代わりに止まったページを出し、
 *   /api/ は 503 の halted、/health は halted に mark を返す。
 *   control.embed が true なら、コンソールのページに最初の表示の内容を埋め込む（den と同じ形。initialOf）。control.eventsDelay は /api/events が hello を送るまでの ms。
 */
export async function serveWeb({ css, js, answer, port = 0 }) {
  const logouts = [];
  const control = { status: 303, delay: 0, loggedIn: true, pages: 0, gateway: false, silent: false, down: false, beat: 1000, embed: false, eventsDelay: 0, halted: null };
  const send = (res, status, type, body, headers = {}) => {
    res.writeHead(status, { ...(type ? { "Content-Type": type } : {}), ...headers });
    res.end(body);
  };
  const json = (res, status, value) => send(res, status, "application/json", JSON.stringify(value));
  const server = createServer(async (req, res) => {
    // den が止まっている（使い回した接続で届いた要求も、何も返さずに切る）
    if (control.down) return req.socket.destroy();
    const { pathname } = new URL(req.url, "http://x");
    const method = req.method;
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!control.loggedIn && pathname.startsWith("/api/")) return json(res, 401, { error: "unauthorized", message: "ログインしてください" });
    if (!control.loggedIn && pathname.startsWith("/p/")) return send(res, 303, null, "", { Location: "/login", "Cache-Control": "no-store" });
    // den が止まり、tailscale serve だけが答える
    if (control.gateway) return send(res, 502, "text/plain", "Bad Gateway");
    // 途中の入口が答えないときのように、接続を受けたまま何も返さない
    if (control.silent) return;
    // マイグレーションが止まった den（#815）。コンソールのページの代わりに止まったページを出し、/api/ は 503 の halted で断る
    if (control.halted) {
      if (pathname === "/health") return json(res, 200, { ok: true, halted: control.halted.mark });
      if (pathname.startsWith("/api/")) return json(res, 503, { error: "halted", message: "den の更新が止まっています" });
      if (pathname === "/" || pathname.startsWith("/p/")) {
        control.pages++;
        return send(res, 200, "text/html; charset=utf-8", haltPage(control.halted), { "Cache-Control": "no-store" });
      }
    }
    if (pathname === "/health") return json(res, 200, { ok: true });
    // コンソールのページはどの人格の id でも配る（コンソールの中で人格を差し替えた後に読み直しても、その人格のコンソールを開く）
    // / はコンソールのホーム（表示する人格がいないコンソール）。内容は埋め込まない
    if (pathname === "/" && method === "GET") {
      control.pages++;
      return send(res, 200, "text/html; charset=utf-8", panelDocument(panelScript(null)), { "Cache-Control": "private, no-cache", "Referrer-Policy": "no-referrer" });
    }
    const pageOf = /^\/p\/([^/]+)$/.exec(pathname);
    if (pageOf && method === "GET") {
      control.pages++;
      const id = decodeURIComponent(pageOf[1]);
      const raw = new URL(req.url, "http://x").searchParams.get("at");
      const initial = control.embed ? await initialOf(answer, id, raw !== null && /^\d+$/.test(raw) ? Number(raw) : null) : null;
      const page = panelDocument(panelScript(id), undefined, initial);
      return send(res, 200, "text/html; charset=utf-8", page, { "Cache-Control": "private, no-cache", "Referrer-Policy": "no-referrer" });
    }
    if (pathname === "/panel.css") return send(res, 200, "text/css", css);
    if (pathname === "/panel.js") return send(res, 200, "text/javascript", js);
    if (pathname === "/sw.js") return send(res, 200, "text/javascript", SERVICE_WORKER, { "Cache-Control": "private, no-cache" });
    if (pathname === "/sw-register.js") return send(res, 200, "text/javascript", SW_REGISTER);
    if (pathname === "/login" && method === "GET") return send(res, 200, "text/html; charset=utf-8", `<!doctype html><title>den</title><h1>den にログイン</h1>`);
    if (pathname === "/logout") {
      if (method !== "POST") return send(res, 405, null, "", { Allow: "POST" });
      logouts.push({ origin: req.headers.origin ?? null });
      if (control.delay) await new Promise((resolve) => setTimeout(resolve, control.delay));
      if (control.status === "drop") {
        control.loggedIn = false;
        // 読めない答えを返して切る（ただ切ると、Chromium は使い回した接続の切断として POST を送り直す）
        return req.socket.end("garbage\r\n\r\n");
      }
      if (control.status !== 303) return json(res, control.status, { error: "forbidden", message: "受けない Origin です" });
      control.loggedIn = false;
      return send(res, 303, null, "", { Location: "/login", "Cache-Control": "no-store" });
    }
    // den からの変化の通知（SSE）。つないだら hello と今の一覧・詳細・issue と PR を送り、あとは合図だけを送る
    if (pathname === "/api/events" && method === "GET") {
      const query = new URL(req.url, "http://x").searchParams;
      const id = query.get("id") ?? "";
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" });
      const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      const tryAnswer = async (tool, input) => {
        try {
          return await answer(tool, input);
        } catch {
          return null;
        }
      };
      res.write(": den\n\n");
      // 通知を遅らせる（開いた直後の描画が、埋め込んだ内容だけで描けているかを確かめる）
      if (control.eventsDelay) await new Promise((resolve) => setTimeout(resolve, control.eventsDelay));
      if (res.destroyed) return;
      event("hello", { heartbeat: control.beat, versions: { started: 1_000, personas: 1, events: 0, event_edits: 0, work: 0 } });
      // issue と PR は、コンソールがそのリビジョンを持っていなければ送る（同じリポジトリの人格へ移ったときは送らない）
      const sends = [["personas", "list_personas", {}], ["persona", "get_persona", { id }], ...(query.has("work") ? [] : [["work", "list_work", { repo: id.split("--")[0] }]])];
      for (const [type, tool, input] of sends) {
        const data = await tryAnswer(tool, input);
        if (data) event(type, type === "persona" ? { ...data, after: null } : data);
      }
      const timer = setInterval(() => res.write(":\n\n"), control.beat);
      req.on("close", () => clearInterval(timer));
      return;
    }
    const api = /^\/api\/([^/]+)$/.exec(pathname);
    if (api && method === "POST") {
      try {
        return json(res, 200, await answer(decodeURIComponent(api[1]), JSON.parse(body || "{}")));
      } catch (error) {
        return json(res, 400, { error: error?.code ?? "tool_error", message: error?.message ?? String(error) });
      }
    }
    return send(res, 404, null, "");
  });
  // den が止まっている間は、新しい接続も受けてすぐ切る
  server.on("connection", (socket) => { if (control.down) socket.destroy(); });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  const stop = () => { control.down = true; server.closeAllConnections(); };
  return { origin, logouts, control, close, stop };
}

/** 場面の会話の記録の seq の始まり。会話は記録の並びの新しい側に入る。 */
const TALK_SEQ = 100_000;

/**
 * 場面の会話の seq。行が指す記録（sent_seq・received_seq）が talk か、どの記録もなければその seq、ほかの記録が使っていれば TALK_SEQ に会話の番号を足したもの。
 * shots.mjs も同じ決め方をする。
 */
export function talkSeq(m, events = []) {
  const seq = m.sent_seq ?? m.received_seq ?? null;
  if (seq === null) return TALK_SEQ + m.id;
  const used = events.find((e) => e.seq === seq);
  return !used || used.kind === "talk" ? seq : TALK_SEQ + m.id;
}

/**
 * 場面の会話（scenes.mjs の message の形。from_persona・to_persona・digest など）と人格の記録 events を、人格 id の並びにする。
 * 会話は送り主か宛先が id のものだけをメッセージの記録（全体の talk）にし、seq は talkSeq。同じ seq の人格の talk の記録は置き換える。
 */
export function withTalks(messages, id, events = []) {
  const talks = (messages ?? []).filter((m) => m.from_persona === id || m.to_persona === id).map((m) => {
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
  return [...events.filter((e) => !seqs.has(e.seq)), ...talks];
}

/**
 * 場面のデータ（scenes.mjs の payloads）から、読むだけのツールに答える。会話（payloads.messages）は人格の記録の並びに混ぜる。
 * @param {{ daemon: object, personas: object[], work?: object, messages?: object[] }} payloads
 */
export function sceneAnswer(payloads) {
  return (tool, input) => {
    if (tool === "list_personas") return { ...payloads, daemon: { ...payloads.daemon, started_at: 1_000 } };
    if (tool === "get_persona") {
      const p = payloads.personas.find((x) => x.id === input.id);
      if (!p) throw { code: "not_found", message: "人格がいません" };
      const events = withTalks(payloads.messages, p.id, p.events ?? []);
      const seqs = events.map((e) => e.seq);
      const range = { oldest: seqs.length ? Math.min(...seqs) : null, newest: seqs.length ? Math.max(...seqs) : null };
      const matched = events.filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before)).sort((a, b) => b.seq - a.seq);
      return { ...p, events: matched.slice(0, input.limit ?? 100), events_more: matched.length > (input.limit ?? 100), events_range: range };
    }
    if (tool === "list_work") {
      const repo = input.repo;
      return payloads.work ?? { repo, repo_full: `example/${repo}`, work_rev: 0, issues_at: null, pulls_at: null, issues: [], pulls: [] };
    }
    // issue の本文。本文は場面の bodies（番号 → GitHub が描いた HTML。コンソールは body_html を出す）。false なら GitHub で引けなかった
    if (tool === "get_issue") {
      // outside は一覧にない issue（閉じた古い issue など）。get_issue では引ける
      const i = [...(payloads.work?.issues ?? []), ...(payloads.outside ?? [])].find((x) => x.number === input.issue);
      if (!i) throw { code: "invalid", message: `#${input.issue} は issue ではありません` };
      const body = payloads.bodies?.[input.issue];
      if (body === false) throw { code: "github_failed", message: "GitHub で引けませんでした" };
      return { number: i.number, title: i.title, body: "", body_html: body ?? "", state: i.state ?? "open", labels: i.labels ?? [], author: i.author ?? "example-bot", created_at: i.updated_at, updated_at: i.updated_at, url: i.url };
    }
    throw { code: "unknown_tool", message: `${tool} はありません` };
  };
}

/**
 * コンソールのページに埋め込む最初の表示の内容（src/initial.ts の panelInitial と同じ形）を、answer で読んで作る。リビジョンは /api/events の hello と同じ den のもの。
 * 詳細のタイムラインの答えの引数は、コンソールと同じところ（panel/zoom.js の zoomQueries）から作る。
 * 一覧を読めなければ null（埋め込まない）。
 */
export async function initialOf(answer, id, at) {
  const read = async (tool, input) => {
    try {
      return await answer(tool, input);
    } catch {
      return null;
    }
  };
  const personas = await read("list_personas", {});
  if (!personas) return null;
  const persona = await read("get_persona", { id });
  const head = { started: 1_000, personas: 1 };
  if (!persona) return { id, versions: head, personas, persona: null, work: null, gone: true, calls: [] };
  const work = await read("list_work", { repo: id.split("--")[0] });
  const versions = { ...head, events: persona.events_range?.newest ?? 0, event_edits: 0, work: work?.work_rev ?? 0 };
  const calls = [];
  const call = async (query) => {
    const input = { id, events_only: true, ...query };
    const result = await read("get_persona", input);
    if (result) calls.push({ name: "get_persona", input, result });
    return result;
  };
  // 中心は at か、一番新しい記録を 1 件読んだ答えの記録
  const latest = at === null ? await call(zoomQueries.latest()) : null;
  const center = at ?? latest?.events?.[0]?.seq ?? null;
  if (center !== null) for (const query of zoomQueries.around(center)) await call(query);
  return { id, versions, personas, persona, work, calls };
}
