// コンソールの、den からの変化の通知（SSE）のつなぎ方。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。届いた内容の当て方は load.js（onHello、onLive、onLinkError）、つなぐときに伝えるリビジョンは load.js の liveQuery。
//
// コンソールは変化の通知を 1 本つなぐ。つながりの状態（state.link）は 3 つ:
// - live: つながっている（hello が届いた）
// - retrying: つないでいる・つなぎ直している
// - down: 切れた（続けて DOWN_AFTER 回つなげなかった、ログインが切れた、den が断った）。切れた後も、間をおいてつなぎ直し続ける
//   （ログインが切れたときと den が断ったときは、つなぎ直さない。「読み直す」「もう一度試す」と、見えたとき・人格を移ったときはつなぎ直す）
// den は HEARTBEAT（hello の heartbeat）ごとに空の合図を送る。合図も通知も BEAT_MISSES 回分の間届かなければ、切れたとみなしてつなぎ直す
// （スマホのスリープ明けに、切れたまま気づかない形を防ぐ）。
// コンソールが隠れている間（visibilitychange）は閉じ、見えたらすぐつなぎ直す。端末がつながり直したとき（online）も、すぐつなぎ直す。
// つなげなかったら RETRY_FIRST から倍にして RETRY_MAX までおいて、つなぎ直す。
import { set, state } from './common.js';

const RETRY_FIRST = 1e3, RETRY_MAX = 30e3, DOWN_AFTER = 3, BEAT_MISSES = 3;
/** つなぎ直しても通らない失敗。ログインが切れた（401）と、den が断った（4xx。tool_error はボディに理由があるもの、upstream_error はないもの）。 */
const FINAL = new Set(['needs_reauth', 'tool_error', 'upstream_error']);
// 確かめ（test/panel/events.mjs）では window.DEN_HEARTBEAT で、hello が届くまでの合図の間隔を短くする
const HEARTBEAT = Number(window.DEN_HEARTBEAT) || 15e3;

export function createLive(ctx) {
  let controller = null; // 読んでいる通知の止め方
  let gen = 0; // つなぐたびに進める。前のつなぎの通知と失敗は当てない
  let fails = 0; // 続けてつなげなかった回数
  let retryTimer = null, watchdog = null;
  let beat = HEARTBEAT;
  let ready = false; // 今のつなぎで hello が届いた

  /** 合図を待ち直す。BEAT_MISSES 回分の間なにも届かなければ、切れたとみなす。 */
  function arm(my) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { if (my === gen) drop(my, null); }, beat * BEAT_MISSES);
  }

  /** 読んでいる通知を閉じる（つなぎ直しの予定は残す）。 */
  function close() {
    gen++;
    ready = false;
    clearTimeout(watchdog);
    watchdog = null;
    if (controller) {
      controller.abort();
      controller = null;
    }
  }

  /** つなぐ（つないでいれば、閉じてつなぎ直す）。隠れている間はつながない。表示する人格がない（ホーム）ときは、id を付けずにつなぐ。 */
  function connect() {
    clearTimeout(retryTimer);
    retryTimer = null;
    close();
    if (!ctx.port || document.hidden) return;
    const my = gen;
    const c = controller = new AbortController();
    if (state.link === 'live') set({ link: 'retrying' });
    arm(my);
    ctx.port.stream(ctx.liveQuery(), {
      signal: c.signal,
      onBeat: () => { if (my === gen) arm(my); },
      onEvent: (type, data) => {
        if (my !== gen) return;
        arm(my);
        if (type === 'hello') return hello(my, data);
        ctx.onLive(type, data);
      },
    }).then(() => drop(my, null), error => drop(my, error));
  }

  function hello(my, data) {
    fails = 0;
    ready = true;
    const ms = data && Number(data.heartbeat);
    if (ms > 0) beat = ms;
    arm(my);
    set({ link: 'live' });
    ctx.onHello(data);
  }

  /**
   * 切れた（den が閉じた、つなげない、合図が途切れた）。間をおいてつなぎ直す。
   * つなぎ直しても通らない失敗（ログインが切れた、den が断った 4xx）では、つなぎ直さずに理由を出す（ログインが切れたらログインの画面へ移る）。
   */
  function drop(my, error) {
    if (my !== gen) return;
    close();
    if (error && FINAL.has(error.code)) {
      set({ link: 'down' });
      ctx.onLinkError(error);
      return;
    }
    fails++;
    const down = fails >= DOWN_AFTER;
    set({ link: down ? 'down' : 'retrying' });
    if (down) ctx.onLinkError(error && error.code !== 'cancelled' ? error : { code: 'server_unavailable', message: 'den に届きません', retryable: true });
    if (document.hidden) return;
    retryTimer = setTimeout(connect, Math.min(RETRY_FIRST * 2 ** (fails - 1), RETRY_MAX));
  }

  /** 待たずにつなぎ直す（表示する人格を差し替えた、「読み直す」「もう一度試す」）。失敗の回数は数え直す。 */
  function relink() {
    fails = 0;
    connect();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(retryTimer);
      retryTimer = null;
      close();
      return;
    }
    relink();
  });
  window.addEventListener('online', () => { if (!document.hidden && state.link !== 'live') relink(); });

  return {
    relink,
    /** 今のつなぎで hello が届いたか（会話の初めの読み込みは、つながってから始める）。 */
    get linkReady() { return ready; },
  };
}
