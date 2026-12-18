// 確かめ（events.mjs、shots.mjs）で、コンソールの本物のインターフェース（panel/web-port.js）がページの中の代用品の den を呼ぶための入口。
// ページの fetch を差し替え、同じサイトの /api/<ツールの名前>（POST）と /api/events（SSE）にページの中で答える。ほかは本物の fetch に渡す。
// ツールの答えとリビジョンは代用品が渡す（__installDen）。SSE の送り方は den（src/stream.ts）と同じ: つないだ直後に hello と、持っているリビジョンからの差分を送り、
// __push() で変わった内容だけを送る（den の変化の通知）。表示するリポジトリの人格が一覧にいなければ gone を送る。合図（コメント行）は den.beat ごとに送る。

/**
 * addInitScript で入れる。window.__installDen(den) を置く。den は:
 * - call(tool, input, signal): /api/<tool> の答え（Promise も可）。{ code, message } を投げると失敗（den が断る種類は本物と同じ 4xx、ほかは 503）
 * - read(tool, input): 送り出しが読む今の内容（list_personas、list_work、list_repo_timeline）。すぐ返す
 * - versions(): 今のリビジョン { started, personas, events, event_edits, work }
 * - home(): コンソールのホームのリビジョン（hello の home と home の通知。省くと hello の home は null で、home は送らない）。クエリに repo がなければ（ホーム）、一覧とホームのリビジョンだけを送る
 * - open(query): つなぐのを断るなら { status, body }（省くとつなぐ）
 * - log(entry): 送ったもの（{ tool: "push:<通知>", input }）とつないだもの（{ tool: "events", input: クエリ }）を残す（省くと残さない）
 * - beat: 合図の間隔（ms。省くと 300）
 */
export function fakeTransport() {
  window.__installDen = (den) => {
    const realFetch = window.fetch.bind(window);
    const encoder = new TextEncoder();
    const streams = new Set();
    const beat = den.beat ?? 300;
    const log = den.log ?? (() => {});
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    // den が断ったとき（4xx）のステータス（src/errors.ts の ERROR_STATUS と同じ）。コンソールには code が tool_error、result.error がこの種類で届く
    const STATUS = { tool_error: 400, invalid: 400, forbidden: 403, not_found: 404, unknown_tool: 404, conflict: 409, slots_full: 409, unavailable: 409, gone: 410 };
    const abortError = () => new DOMException("aborted", "AbortError");
    const aborted = (signal) => new Promise((_, reject) => {
      if (signal.aborted) reject(abortError());
      signal.addEventListener("abort", () => reject(abortError()), { once: true });
    });

    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
      const signal = init.signal;
      if (signal?.aborted) throw abortError();
      if (url.pathname === "/api/events") return open(Object.fromEntries(url.searchParams), signal);
      const tool = decodeURIComponent(url.pathname.slice("/api/".length));
      const args = init.body ? JSON.parse(String(init.body)) : {};
      try {
        const work = Promise.resolve().then(() => den.call(tool, args, signal));
        const payload = await (signal ? Promise.race([work, aborted(signal)]) : work);
        if (signal?.aborted) throw abortError();
        return json(200, payload);
      } catch (error) {
        if (error && error.name === "AbortError") throw error;
        const code = error?.code ?? "tool_error";
        return json(STATUS[code] ?? 503, { error: code, message: error?.message ?? String(error) });
      }
    };

    /** リビジョンのクエリを数にする。なければ null。 */
    const num = (q, key) => (q[key] === undefined || q[key] === "" ? null : Number(q[key]));
    /** issue と PR の内容を比べる鍵（時刻のように毎回変わる値は外す）。 */
    const workKey = (w) => JSON.stringify(w, (k, v) => (["issues_at", "pulls_at", "updated_at"].includes(k) ? undefined : v));

    function open(query, signal) {
      log({ tool: "events", input: query });
      const refused = den.open ? den.open(query) : null;
      if (refused) return json(refused.status, refused.body);
      let controller;
      const s = { query, closed: false, st: null };
      s.write = (text) => {
        if (s.closed || window.__denSilent) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          s.close();
        }
      };
      s.send = (type, data) => s.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      s.close = (error) => {
        if (s.closed) return;
        s.closed = true;
        clearInterval(s.timer);
        streams.delete(s);
        try {
          if (error) controller.error(error);
          else controller.close();
        } catch {
          // 読む側がもう切った
        }
      };
      const body = new ReadableStream({ start: (c) => { controller = c; }, cancel: () => s.close() });
      signal?.addEventListener("abort", () => s.close(abortError()), { once: true });
      streams.add(s);
      s.timer = setInterval(() => s.write(":\n\n"), beat);
      s.write(": den\n\n");
      setTimeout(() => push(s), 0);
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }

    /** 1 本の SSE に、変わった内容を送る（つないだ直後は hello と、持っているリビジョンからの差分）。force なら、一覧は変わっていなくても送る。 */
    function push(s, force = false) {
      if (s.closed || window.__denSilent) return;
      const q = s.query;
      const v = den.versions();
      if (!s.st) {
        const same = num(q, "started") === v.started;
        s.st = { personas: null, workKey: undefined, events: num(q, "events"), work: same ? num(q, "work") : null };
        const home = den.home ? den.home() : null;
        s.st.home = JSON.stringify(home);
        s.send("hello", { heartbeat: beat, versions: v, home });
      }
      const st = s.st;
      // ホームのリビジョン（den.home。省くと送らない）は、表示するリポジトリによらず、変わったときに送る
      if (den.home) {
        const home = den.home();
        const key = JSON.stringify(home);
        if (key !== st.home) {
          log({ tool: "push:home", input: {} });
          s.send("home", home);
          st.home = key;
        }
      }
      const list = den.read("list_personas", {});
      const listKey = JSON.stringify(list);
      if (force || listKey !== st.personas) {
        log({ tool: "push:personas", input: {} });
        s.send("personas", list);
        st.personas = listKey;
      }
      // リポジトリの画面（repo）では、リポジトリ 1 つ分の記録と issue と PR も送る。repo がなければホーム
      if (q.repo) pushTeam(s, q.repo, v, list);
    }

    function pushWork(s, repo) {
      const st = s.st;
      const w = den.read("list_work", { repo });
      const key = workKey(w);
      // コンソールが同じリビジョンを持っていれば、初めは送らない
      const held = st.workKey === undefined && st.work !== null && w && st.work === w.work_rev;
      if (w && !held && key !== st.workKey) {
        log({ tool: "push:work", input: {} });
        s.send("work", w);
      }
      st.workKey = key;
    }

    /** リポジトリ 1 つ分の記録（list_repo_timeline）の差分。つないだ直後は必ず 1 回送り、リビジョンを渡されていなければ after を null にして一番新しいものから送る。書き換えは送らない。 */
    function pushTeam(s, repo, v, list) {
      const st = s.st;
      if (Array.isArray(list?.personas) && !list.personas.some((p) => p.repo === repo)) {
        if (!st.gone) s.send("gone", { repo });
        st.gone = true;
        st.teamSent = false;
        return;
      }
      st.gone = false;
      if (st.teamSent === undefined && num(s.query, "started") !== v.started) st.events = null;
      const after = st.events;
      const page = den.read("list_repo_timeline", { repo, limit: 200 });
      const events = after === null ? page.events : page.events.filter((e) => e.seq > after);
      if (!st.teamSent || events.length) {
        log({ tool: "push:repo", input: { repo, after } });
        s.send("repo", { ...page, events, after, updated: [], edits: [] });
      }
      st.teamSent = true;
      st.events = page.versions.events;
      pushWork(s, repo);
    }

    /** den の変化の通知。つないでいる SSE のすべてに、変わった内容を送る。force なら、一覧は変わっていなくても送る。 */
    window.__push = ({ force = false } = {}) => {
      for (const s of [...streams]) push(s, force);
    };
    /** つないでいる SSE の数。 */
    window.__streams = () => streams.size;
    /** つないでいる SSE のすべてに、通知を 1 つそのまま送る（遅れて届いた古い内容など）。 */
    window.__sendRaw = (type, data) => {
      for (const s of [...streams]) s.send(type, data);
    };
    /** つないでいる SSE を、途中で切れた形で閉じる（回線が切れた）。 */
    window.__sseDrop = () => {
      for (const s of [...streams]) s.close(new TypeError("network"));
    };
    /** on の間は、何も送らない（合図も通知も。答えない中継、スリープで止まった回線）。 */
    window.__sseSilent = (on) => {
      window.__denSilent = on;
    };
  };
}
