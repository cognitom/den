// 確かめ（events.mjs、shots.mjs）で、コンソールの本物のインターフェース（panel/web-port.js）がページの中の代用品の den を呼ぶための入口。
// ページの fetch を差し替え、同じサイトの /api/<ツールの名前>（POST）と /api/events（SSE）にページの中で答える。ほかは本物の fetch に渡す。
// ツールの答えとリビジョンは代用品が渡す（__installDen）。SSE の送り方は den（src/stream.ts）と同じ: つないだ直後に hello と、持っているリビジョンからの差分を送り、
// __push() で変わった内容だけを送る（den の変化の通知）。表示する人格が一覧にいなければ gone を送る。合図（コメント行）は den.beat ごとに送る。

/**
 * addInitScript で入れる。window.__installDen(den) を置く。den は:
 * - call(tool, input, signal): /api/<tool> の答え（Promise も可）。{ code, message } を投げると失敗（tool_error は 400、ほかは 503）
 * - read(tool, input): 送り出しが読む今の内容（list_personas、get_persona、list_work）。すぐ返す
 * - versions(): 今のリビジョン { started, personas, events, event_edits, work }
 * - home(): コンソールのホームのリビジョン（hello の home と home の通知。省くと hello の home は null で、home は送らない）。クエリに id がなければ（ホーム）、一覧とホームのリビジョンだけを送る
 * - editsSince(rev): 書き換えのリビジョンが rev より後の書き換え [{ seq, rev?, title | digest・act・flagged_at・flaggable }]。出せなければ null（省くと null）
 * - allow(type): その通知（persona、work）を今送るか（省くと送る）。送らなかった分は、次に送るときに差分で送る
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
        return json(code === "tool_error" ? 400 : 503, { error: code, message: error?.message ?? String(error) });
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

    /** 1 本の SSE に、変わった内容を送る（つないだ直後は hello と、持っているリビジョンからの差分）。force なら、一覧と詳細は変わっていなくても送る。 */
    function push(s, force = false) {
      if (s.closed || window.__denSilent) return;
      const q = s.query;
      const v = den.versions();
      if (!s.st) {
        const same = num(q, "started") === v.started;
        s.st = {
          personas: null, detail: null, personaSent: false, workKey: undefined,
          events: num(q, "events"),
          edits: num(q, "event_edits") === null ? null : same ? num(q, "event_edits") : -1,
          work: same ? num(q, "work") : null,
        };
        const home = den.home ? den.home() : null;
        s.st.home = JSON.stringify(home);
        s.send("hello", { heartbeat: beat, versions: v, home });
      }
      const st = s.st;
      // ホームのリビジョン（den.home。省くと送らない）は、表示する人格によらず、変わったときに送る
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
      // id がなければコンソールのホーム。人格の一覧とホームのリビジョンだけを送る
      if (!q.id) return;
      // 表示する人格が一覧にいなければ、いないことを 1 回伝え、ほかは送らない
      if (Array.isArray(list?.personas) && !list.personas.some((p) => p.id === q.id)) {
        if (!st.gone) {
          log({ tool: "push:gone", input: { id: q.id } });
          s.send("gone", { id: q.id });
        }
        st.gone = true;
        st.detail = null;
        return;
      }
      st.gone = false;
      if (!den.allow || den.allow("persona", s)) {
        let after = st.events;
        let input = after === null ? { id: q.id } : { id: q.id, after };
        let d = den.read("get_persona", input);
        // den の記録が、送った一番新しい seq より前で終わっている。絞らずに送り直す
        if (d && after !== null && (d.events_range?.newest ?? 0) < after) {
          after = null;
          input = { id: q.id };
          d = den.read("get_persona", input);
        }
        if (d) {
          const { events = [], events_more: _more, events_range: _range, versions: _versions, ...rest } = d;
          const detailKey = JSON.stringify(rest);
          const reset = st.events !== null && after === null;
          if (force || !st.personaSent || reset || events.length || detailKey !== st.detail) {
            log({ tool: "push:persona", input });
            s.send("persona", { ...d, after });
            st.personaSent = true;
          }
          st.detail = detailKey;
          st.events = Math.max(after ?? 0, events[0]?.seq ?? 0, after === null ? (d.versions?.events ?? 0) : 0);
        }
      }
      if (st.edits === null) st.edits = v.event_edits;
      else if (st.edits !== v.event_edits) {
        const edits = den.editsSince ? den.editsSince(st.edits) : null;
        log({ tool: "push:edits", input: { event_edits: st.edits } });
        s.send("edits", { event_edits: v.event_edits, edits });
        st.edits = v.event_edits;
      }
      if (!den.allow || den.allow("work", s)) {
        const w = den.read("list_work", { repo: q.id.split("--")[0] });
        const key = workKey(w);
        // コンソールが同じリビジョンを持っていれば、初めは送らない
        const held = st.workKey === undefined && st.work !== null && w && st.work === w.work_rev;
        if (w && !held && key !== st.workKey) {
          log({ tool: "push:work", input: {} });
          s.send("work", w);
        }
        st.workKey = key;
      }
    }

    /** den の変化の通知。つないでいる SSE のすべてに、変わった内容を送る。force なら、一覧と詳細は変わっていなくても送る。 */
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
