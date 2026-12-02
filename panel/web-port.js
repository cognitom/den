// コンソールが den を呼ぶインターフェース（HTTP サーバー向け）。同じサイトの /api/<ツールの名前> を呼び、/api/events の SSE を読む。約束は port.js。

/** 止めたときの失敗。 */
const CANCELLED = { code: 'cancelled', message: '呼び出しを止めました' };

/**
 * HTTP サーバー向けのインターフェースを作る。
 * @param {{ fetch?: typeof fetch, toLogin?: () => void, toHalted?: () => void }} [options] toLogin はログインの画面へ移す（401 のときとログアウトのとき）。
 *   toHalted は、den のマイグレーションが止まった（503 の `halted`）ときにページを読み直す（1 回だけ）。
 * @returns {import('./port.js').Port}
 */
export function createWebPort(options = {}) {
  const doFetch = options.fetch ?? ((...a) => fetch(...a));
  const toLogin = options.toLogin ?? (() => location.assign('/login'));
  // den のマイグレーションが止まった（503 の halted）ら、読み直して「den の更新が止まっています」のページを開く。読み直すのは 1 回だけ
  const toHalted = options.toHalted ?? (() => location.reload());
  let halted = false;

  /** 届かなかったときの失敗。signal で止めたなら cancelled。 */
  const unreachable = signal => (signal && signal.aborted ? CANCELLED : { code: 'server_unavailable', message: 'den に届きません', retryable: true });

  /** 失敗のレスポンスを PortError にする。401 はログインの画面へ移す。500 以上は、ボディに error があっても den に届かなかったものとして扱う。tool_error は 4xx だけ。 */
  function failed(response, body, read) {
    if (response.status === 401) {
      toLogin();
      return { code: 'needs_reauth', message: 'ログインしてください' };
    }
    const message = read && body && typeof body.error === 'string' ? String(body.message ?? body.error) : `HTTP ${response.status}`;
    if (response.status === 503 && read && body && body.error === 'halted' && !halted) {
      halted = true;
      toHalted();
    }
    if (response.status >= 500) return { code: 'server_unavailable', message, retryable: true };
    if (read && body && typeof body.error === 'string') return { code: 'tool_error', message, result: body };
    return { code: 'upstream_error', message };
  }

  /** /api を 1 回呼ぶ。失敗は PortError で投げる。 */
  async function call(tool, input = {}, opts = {}) {
    const { signal } = opts;
    let response;
    try {
      response = await doFetch(`/api/${encodeURIComponent(tool)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input ?? {}), credentials: 'same-origin', signal,
      });
    } catch {
      throw unreachable(signal);
    }
    let body, read = true;
    try {
      body = await response.json();
    } catch {
      read = false;
    }
    // ボディを読み切る前に打ち切った
    if (!read && signal && signal.aborted) throw CANCELLED;
    if (response.ok) {
      if (!read) throw { code: 'upstream_error', message: 'den の返事を読めません' };
      return { payload: body };
    }
    throw failed(response, body, read);
  }

  /**
   * /api/events の SSE を 1 本読む。query はクエリの値（値が null・undefined のものは付けない）。
   * 届いたものを、名前のある通知は onEvent(type, data)、合図（コメント行）は onBeat() で渡す。data が JSON で読めない通知は捨てる。
   * den がボディを閉じたら解決し、つなげない・途中で切れたら PortError で reject する（signal で止めたら cancelled）。
   */
  async function stream(query, { onEvent, onBeat, signal } = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) if (value !== null && value !== undefined) params.set(key, String(value));
    let response;
    try {
      response = await doFetch(`/api/events?${params}`, { headers: { Accept: 'text/event-stream' }, credentials: 'same-origin', cache: 'no-store', signal });
    } catch {
      throw unreachable(signal);
    }
    if (!response.ok || !response.body) {
      let body, read = true;
      try {
        body = await response.json();
      } catch {
        read = false;
      }
      throw failed(response, body, read);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const block = text => {
      let type = 'message';
      const data = [];
      let beat = false;
      for (const line of text.split('\n')) {
        if (line.startsWith(':')) { beat = true; continue; }
        const at = line.indexOf(':');
        const field = at < 0 ? line : line.slice(0, at);
        const value = at < 0 ? '' : line.slice(at + 1).replace(/^ /, '');
        if (field === 'event') type = value;
        else if (field === 'data') data.push(value);
      }
      if (!data.length) {
        if (beat && onBeat) onBeat();
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(data.join('\n'));
      } catch {
        return;
      }
      if (onEvent) onEvent(type, parsed);
    };
    // 塊の末尾の \r は、次の塊の頭の \n と組になりうるので持ち越してから改行にそろえる
    let carry = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        let text = carry + (done ? decoder.decode() : decoder.decode(value, { stream: true }));
        carry = !done && text.endsWith('\r') ? '\r' : '';
        if (carry) text = text.slice(0, -1);
        buffer += text.replace(/\r\n?/g, '\n');
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const part = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          block(part);
        }
        if (done) break;
      }
    } catch {
      throw unreachable(signal);
    }
  }

  /**
   * /logout に POST して、この端末のログインを消し、ログインの画面へ移す。den はログインの画面への 303 で答える（移るのはインターフェースが行うので、その先は読まない）。
   * den が断ったとき（4xx）だけ PortError で reject し、移らない。届かないか 500 以上なら、den がもうログインを消したかもしれないので、ログインの画面へ移す。
   */
  async function logout() {
    let response;
    try {
      response = await doFetch('/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' });
    } catch {
      return toLogin();
    }
    if (response.ok || response.type === 'opaqueredirect' || response.status >= 500) return toLogin();
    throw { code: 'tool_error', message: `HTTP ${response.status}` };
  }

  return { call, stream, logout };
}
