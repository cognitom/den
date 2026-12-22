// コンソールの履歴。レールか一覧で選ぶたびに履歴に積む。重ねて出したドロワーも履歴の層として積み（history.state の layer）、戻ると閉じる。
// ページは読み直さずに、アドレスだけを替えて描き直す。アドレスの形は address.ts。
import { useSyncExternalStore } from "react";
import { AXES, placeOf, recordOf, withRecord } from "./address.ts";

/**
 * 履歴の項目に載せるもの。layer の drawer は重ねて出したドロワー。
 * back は、画面の中で開いて積んだ項目（1 列のイシューの画面、「外から」のシート）で、閉じるときは戻るで外す。
 * pane は、1 列のイシューの画面で最初の列のほかに出している列（pull か log）。pull は、そのとき PR の列に出している PR の番号（PR のリストで選んだもの）。
 * under は、その下の項目が back か。
 * record は、記録の詳細を開いて積んでから（pushRecord）、詳細を引き継いで積んだ項目の数（開いて積んだ項目は 1。閉じるときは、その数だけ戻る。leaveRecord）。
 * 固定して開いたときと、アドレスで開いたときは積まないので、ない。
 * settings は、本文の代わりに開いている設定の画面（アカウント・保存とバックアップ・会議と共有のメモリ・フィルター）。アドレスには載せず、同じアドレスの層として積む。
 * sdepth は、閉じるときに戻る数（設定の画面を開く前の項目まで。重ねたドロワーの項目では、その分も足す）。読み直した後など、積んだ数が分からなければ 0 で、閉じるときは置き換える。
 * sunder は、設定の画面の中で、その上に積んで開いた下の設定の画面（カスタムフィルターの上の標準フィルター、ログフィルターの上のカスタムフィルター）。
 * sback は、そこまで戻る数（積んだ項目は 1。重ねたドロワーの項目では、その分も足す）。「‹」はその数だけ戻って下の設定の画面に着く（backSettings）。
 */
type Entry = { layer?: "drawer"; back?: boolean; pane?: Pane; pull?: number | null; under?: boolean; record?: number; settings?: Settings; sdepth?: number; sunder?: Settings; sback?: number } | null;
/** 本文の代わりに開く設定の画面。account はアカウント、store は保存とバックアップ、meeting は会議と共有のメモリ、custom・std・log はカスタム・標準・ログのフィルター（FilterView.tsx）。 */
export type Settings = "account" | "store" | "meeting" | "custom" | "std" | "log";
const SETTINGS: readonly Settings[] = ["account", "store", "meeting", "custom", "std", "log"];
const settingsOf = (v: unknown): Settings | null => (SETTINGS.includes(v as Settings) ? (v as Settings) : null);
/** 項目の sback（なければ 0）。 */
const sbackIn = (st: Entry): number => (Number.isSafeInteger(st?.sback) && st!.sback! > 0 ? st!.sback! : 0);
/** 項目の sunder と sback を、設定の画面の項目に引き継ぐ形（なければ空）。add は戻る数に足す分（上に重ねたドロワーの項目は 1）。 */
const sunderOf = (st: Entry, add = 0) => (settingsOf(st?.sunder) && sbackIn(st) ? { sunder: st!.sunder!, sback: sbackIn(st) + add } : {});
/** 項目の sdepth（なければ 0）。 */
const sdepthIn = (st: Entry): number => (Number.isSafeInteger(st?.sdepth) && st!.sdepth! > 0 ? st!.sdepth! : 0);
/** 項目の record（なければ 0）。 */
const recordIn = (st: Entry): number => (Number.isSafeInteger(st?.record) && st!.record! > 0 ? st!.record! : 0);
/** href がアドレスに記録の詳細を載せているか。 */
const hasAt = (href: string) => new URL(href, location.origin).searchParams.has("at");
/** 項目 st から record を外したもの。 */
function withoutRecord(st: Entry): Entry {
  if (!st) return null;
  const { record: _, ...rest } = st;
  return Object.keys(rest).length ? rest : null;
}
/** 詳細を引き継いで積む項目に載せる record（引き継がなければ載せない）。 */
const carried = (st: Entry, href: string) => (recordIn(st) && hasAt(href) ? { record: recordIn(st) + 1 } : {});
/** 下の項目から引き継ぐ、出している列（1 列のイシューの画面の pane・pull・under）。 */
const underOf = (st: Entry) => (st?.pane ? { pane: st.pane, pull: st.pull ?? null, under: st.under === true } : {});
/** 1 列のイシューの画面で、最初の列のほかに出す列。 */
export type Pane = "pull" | "log";
const paneOf = (v: unknown): Pane | null => (v === "log" || v === "pull" ? v : null);

const listeners = new Set<() => void>();
const notify = () => {
  for (const f of listeners) f();
};
/** 今の履歴の項目。back・pane は Entry のもの。 */
export type HistoryEntry = { href: string; layer: string | null; back: boolean; pane: Pane | null; pull: number | null; under: boolean; record: number; settings: Settings | null };
let seen: HistoryEntry | null = null;
/** 今の履歴の項目（アドレスと層）。同じなら同じものを返す。 */
function entry(): HistoryEntry {
  const href = location.pathname + location.search;
  const st = history.state as Entry;
  const layer = st?.layer ?? null, back = st?.back === true, pane = paneOf(st?.pane), under = st?.under === true, record = recordIn(st), settings = settingsOf(st?.settings);
  const pull = pane && Number.isSafeInteger(st?.pull) ? (st!.pull as number) : null;
  if (!seen || seen.href !== href || seen.layer !== layer || seen.back !== back || seen.pane !== pane || seen.pull !== pull || seen.under !== under || seen.record !== record || seen.settings !== settings) {
    seen = { href, layer, back, pane, pull, under, record, settings };
  }
  return seen;
}

/**
 * 移る先 href に、開いている記録の詳細（at・of）を引き継ぐ。同じリポジトリ（同じパス）のまま軸を替えるか、軸の中で選ぶものを替えるときだけ引き継ぎ、
 * ほかの表示かリポジトリに替えると詳細を閉じる。
 * moving（go・pushOpen で移る）なら、1 列では軸の中で選ぶもの（issue や担当）を替えるときも閉じる（全面の詳細の下だけが替わって、移ったのが見えなくならない。goIssue・goMember と同じ）。
 */
function keepRecord(href: string, moving = false): string {
  const here = new URL(location.href);
  const to = new URL(href, location.origin);
  if (to.pathname !== here.pathname || to.searchParams.has("at")) return href;
  if (moving && document.documentElement.classList.contains("den-one") && [...to.searchParams.keys()].some((k) => k !== "view")) return href;
  const at = recordOf(here.pathname, here.search, placeOf(here.pathname, here.search, "issues"));
  const view = to.searchParams.get("view");
  if (!at || (view !== null && !AXES.some((a) => a === view))) return href;
  return withRecord(href, at);
}

/** 画面の中で開いたもの（1 列のイシューの画面、「外から」のシート、PR とログの列）を、href の項目として積む（閉じるときは戻るで外す）。pull は PR の列に出す PR の番号。 */
export function pushOpen(href: string, pane: Pane | null = null, pull: number | null = null): void {
  const st = history.state as Entry;
  const to = keepRecord(href, true);
  history.pushState({ back: true, ...(pane ? { pane, pull, under: st?.back === true } : {}), ...carried(st, to) } satisfies Entry, "", to);
  notify();
}

/**
 * 記録の詳細を開いて、href（詳細を載せたアドレス）の項目として積む。閉じるときは戻るで外す。
 * 下の項目からは、出している列（1 列のイシューの画面の pane・pull）だけを持つ。開いて積んだ印（back・under）は持たない
 * （イシューの画面の閉じる操作が、記録の項目を戻らないように）。
 */
export function pushRecord(href: string): void {
  const st = history.state as Entry;
  history.pushState({ ...(st?.pane ? { pane: st.pane, pull: st.pull ?? null } : {}), record: 1 } satisfies Entry, "", href);
  notify();
}

/** 記録の詳細だけを替えたアドレス href に置き換える（ほかの記録に替える、固定して開いた詳細を閉じる）。項目に載せたものは保ち、詳細を引き継がない。詳細を外したら record も外す。 */
export function swapRecord(href: string): void {
  history.replaceState(hasAt(href) ? history.state : withoutRecord(history.state as Entry), "", href);
  notify();
}

/** 閉じた詳細の、戻った後に着く表示（leaveRecord）。then は、着いた後に移るアドレス（閉じている途中に詳細の中のリンクを押した。goFromRecord）。 */
let leaving: { href: string; pane: Pane | null; pull: number | null; then: string | null; timer: ReturnType<typeof setTimeout> } | null = null;
/**
 * 詳細を閉じて戻った後に、href の項目をきれいな state で積む（goFromRecord）。着いた項目がドロワーの層か設定の画面でも、その項目を置き換えずに上に積む
 * （次の戻るが、詳細を開いた表示を飛ばさない）。着いた所と同じなら積まないが、移ったとして数える（担当の画面で ?member= の列に寄せ直す）。
 */
function pushAfterBack(href: string): void {
  if (href !== location.pathname + location.search) history.pushState(null, "", href);
  moves += 1;
  notify();
}
/** 戻るが届くのを待つ上限（ms）。遅い端末でも届く長さにし、過ぎたら戻らずにアドレスだけを置き換える。 */
const LEAVE_WAIT = 5000;
/** 戻った後に置き換えるアドレス（goAfterBack）か、戻った後に移るアドレス（push。goFromRecord）。 */
let landing: { href: string; push: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
// 戻るで着いたら、ほかの受け口より先に、着いた項目のアドレスを閉じた後の表示に置き換える（描き直す前に）
if (typeof addEventListener === "function") {
  addEventListener("popstate", () => {
    if (landing) {
      const { href, push, timer } = landing;
      landing = null;
      clearTimeout(timer);
      if (push) return pushAfterBack(href);
      history.replaceState(null, "", href);
      moves += 1;
      return;
    }
    if (!leaving) return;
    const { href, pane, pull, then, timer } = leaving;
    leaving = null;
    clearTimeout(timer);
    const { pane: _p, pull: _q, ...st } = withoutRecord(history.state as Entry) ?? {};
    const next = { ...st, ...(pane ? { pane, pull } : {}) };
    history.replaceState(Object.keys(next).length ? next : null, "", href);
    if (then !== null) pushAfterBack(then);
  });
}

/**
 * 記録の詳細を閉じ、href（詳細を外したアドレス）の表示にする。開いて積んだ項目にいれば、積んだ数だけ戻り、着いた項目のアドレスを href に置き換える
 * （開いた後に移った表示はそのまま保ち、戻るで詳細を開き直さない）。積んでいなければアドレスだけを置き換える。
 */
export function leaveRecord(href: string): void {
  const st = history.state as Entry;
  const n = recordIn(st);
  if (!n) return swapRecord(href);
  if (leaving) return;
  // 遅い端末でも移った表示を失わないよう、LEAVE_WAIT までは次に届く popstate を待つ。届かなければ（戻れなかった）、受け口を外してアドレスだけを置き換える（以後も閉じられる）
  const timer = setTimeout(() => {
    if (leaving?.timer !== timer) return;
    const then = leaving.then;
    leaving = null;
    swapRecord(href);
    if (then !== null) go(then);
  }, LEAVE_WAIT);
  leaving = { href, pane: st?.pane ?? null, pull: st?.pane ? (st.pull ?? null) : null, then: null, timer };
  history.go(-n);
}

/** n 項目戻り、着いた項目を href の表示に置き換える（設定の画面から移る go）。戻るが LEAVE_WAIT までに届かなければ、今の項目を置き換える。 */
function goAfterBack(n: number, href: string): void {
  if (landing || leaving) return;
  const timer = setTimeout(() => {
    if (landing?.timer !== timer) return;
    landing = null;
    history.replaceState(null, "", href);
    moves += 1;
    notify();
  }, LEAVE_WAIT);
  landing = { href, push: false, timer };
  history.go(-n);
}

/**
 * 記録の詳細の中のリンク（番号、人格の名前、↗）で、詳細を閉じて href へ移る。開いて積んだ項目にいれば、積んだ数だけ戻ってから href の項目を積む
 * （戻ると、詳細を開く前の表示に着き、詳細を開き直さない）。積んでいなければ（固定して開いた、アドレスで開いた）、今の項目から詳細を外してから積む。
 * 戻るが LEAVE_WAIT までに届かなければ、今の項目から詳細を外して積む。詳細の上にドロワーを重ねていても同じ（積んだ数はドロワーの分を含む。
 * 積んでいなければ、ドロワーの項目から詳細を外してから go がドロワーの項目を置き換える）。設定の画面では詳細を出していないので go と同じ。
 * 戻っている途中（2 度押した、✕・Esc で閉じた直後）なら、着いた後に移る先をこの href に替える。
 */
export function goFromRecord(href: string): void {
  const st = history.state as Entry;
  if (landing?.push) {
    landing.href = href;
    return;
  }
  if (leaving) {
    leaving.then = href;
    return;
  }
  if (landing || settingsOf(st?.settings) || !hasAt(location.pathname + location.search)) return go(href);
  const base = withRecord(location.pathname + location.search, null);
  const n = recordIn(st);
  if (!n) {
    swapRecord(base);
    return go(href);
  }
  const timer = setTimeout(() => {
    if (landing?.timer !== timer) return;
    landing = null;
    swapRecord(base);
    go(href);
  }, LEAVE_WAIT);
  landing = { href, push: true, timer };
  history.go(-n);
}

/** 積んだ PR かログの列の項目を、列 pane（PR の番号 pull）に置き換える（PR とログの列の間の切り替え。戻る 1 回で最初の列に着く）。 */
export function repickPane(pane: Pane, pull: number | null): void {
  const st = history.state as Entry;
  history.replaceState({ ...st, pane, pull } satisfies Entry, "", location.pathname + location.search);
  notify();
}

/** 戻るで n 項目を外す（届いた popstate で描き直す）。 */
export function goBack(n = 1): void {
  if (n > 0) history.go(-n);
}
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  addEventListener("popstate", onChange);
  return () => {
    listeners.delete(onChange);
    removeEventListener("popstate", onChange);
  };
}

/** 今の履歴の項目。戻る・進むと、アドレスを替えたときに描き直させる。 */
export function useEntry(): HistoryEntry {
  return useSyncExternalStore(subscribe, entry);
}

/** go で移った回数（リンクやレールで選んだ移動。ドロワーや記録の詳細の開け閉め、戻る・進むは数えない）。 */
let moves = 0;
/** go で移った回数。1 回の移動につき 1 度だけすること（担当の画面で ?member= の列に寄せる）の印に使う。 */
export const movesNow = (): number => moves;

/**
 * アドレス href へ移り、履歴に積む。重ねたドロワーの層にいれば、その層を置き換える（戻ると、ドロワーを開く前の表示に戻る）。
 * 層にいて今のアドレスと同じなら、戻るで層を外すだけにする（同じアドレスの項目を残さない）。
 */
export function go(href: string): void {
  const here = location.pathname + location.search;
  href = keepRecord(href, true);
  const st = history.state as Entry;
  // 設定の画面の上に重ねたドロワーから移るときも、設定の画面から移るのと同じにする（下の設定の画面の項目まで戻ってから置き換える）
  if (st?.layer === "drawer" && !settingsOf(st.settings)) {
    if (href === here) return history.back();
    // ドロワーの項目を置き換えるので、詳細を引き継ぐなら、積んだ数はドロワーの項目のまま
    const n = hasAt(href) ? recordIn(st) : 0;
    history.replaceState(n ? ({ record: n } satisfies Entry) : null, "", href);
    moves += 1;
  } else if (settingsOf(st?.settings)) {
    // 設定の画面から移ったら、設定の画面の項目を置き換える（戻ると、設定の画面を開く前の表示に戻る）。
    // 下にも設定の画面の項目を積んでいれば（ドロワーから開き直した、ドロワーを重ねている）、一番下の 1 つまで戻ってから置き換える（戻るで設定の画面を開き直さない）
    const n = sdepthIn(st);
    if (n > 1) return goAfterBack(n - 1, href);
    history.replaceState(null, "", href);
    moves += 1;
  } else if (href !== here) {
    const next = carried(st, href);
    history.pushState(Object.keys(next).length ? (next satisfies Entry) : null, "", href);
    moves += 1;
  }
  notify();
}

/**
 * 今の項目のアドレスだけを href に置き換える（履歴に積まない）。plain なら、項目に載せたもの（開いて積んだ印など）も外す。
 * 記録の詳細を開いて積んだ項目の印（record）は、詳細を引き継ぐときだけ残し（閉じるときに戻るで外す）、詳細を外したら外す。
 */
export function replace(href: string, plain = false): void {
  const st = history.state as Entry;
  const to = keepRecord(href);
  const n = hasAt(to) ? recordIn(st) : 0;
  const rest = withoutRecord(st);
  history.replaceState(plain ? (n ? ({ record: n } satisfies Entry) : null) : n ? { ...rest, record: n } : rest, "", to);
  notify();
}

/** 重ねたドロワーの層を積む（今のアドレスのまま）。もう積んでいれば何もしない。詳細を開いて積んだ項目の上なら、積んだ数を引き継ぐ。 */
export function openLayer(): void {
  const st = history.state as Entry;
  if (st?.layer === "drawer") return;
  const here = location.pathname + location.search;
  // 設定の画面の上に重ねたら、ドロワーの項目も設定の画面を持つ（閉じるときに戻る数は、ドロワーの分を足す）
  const s = settingsOf(st?.settings);
  const over = s ? { settings: s, sdepth: sdepthIn(st) ? sdepthIn(st) + 1 : 0, ...sunderOf(st, 1) } : {};
  history.pushState({ layer: "drawer", ...carried(st, here), ...over } satisfies Entry, "", here);
  notify();
}

/**
 * 設定の画面 kind を、本文の代わりに開く（設定のメニューから）。今のアドレスのまま積む。
 * 重ねたドロワーから開いたら、ドロワーの項目を置き換える。ほかの設定の画面を開いていれば、その項目を置き換える（「‹」の 1 回で、設定の画面を開く前の表示に戻る）。
 * もう開いている画面なら、重ねたドロワーだけを閉じる。
 * over なら、開いている設定の画面の上に積む（「‹」の 1 回で、下の設定の画面に戻る。sunder）。重ねたドロワーから開いたら、ドロワーの項目を置き換えて、その下の設定の画面の上に積む。
 */
export function openSettings(kind: Settings, over = false): void {
  const st = history.state as Entry;
  const here = location.pathname + location.search;
  const now = settingsOf(st?.settings);
  // 上に積むときの印。重ねたドロワーの項目を置き換えるときも、下の設定の画面の項目は 1 つ下
  const on = over && now ? { sunder: now, sback: 1 } : {};
  if (st?.layer === "drawer") {
    if (now === kind) return history.back();
    const { layer: _, sunder: _s, sback: _b, ...rest } = st;
    history.replaceState({ ...rest, settings: kind, sdepth: now ? sdepthIn(st) : 1, ...on } satisfies Entry, "", here);
  } else if (now === kind) return;
  // 上に積む。閉じるときに戻る数は 1 つ足す（分からなければ分からないまま）
  else if (now && over) history.pushState({ ...underOf(st), ...carried(st, here), settings: kind, sdepth: sdepthIn(st) ? sdepthIn(st) + 1 : 0, ...on } satisfies Entry, "", here);
  else if (now) {
    // 置き換えた画面は、下の設定の画面に戻らない（「‹」で閉じる）
    const { sunder: _s, sback: _b, ...rest } = st!;
    history.replaceState({ ...rest, settings: kind, sdepth: sdepthIn(st) } satisfies Entry, "", here);
  }
  // 下の表示の列（pane・pull）と、詳細を開いて積んだ数は引き継ぐ（openLayer と同じ）
  else history.pushState({ ...underOf(st), ...carried(st, here), settings: kind, sdepth: 1 } satisfies Entry, "", here);
  notify();
}

/** 今の設定の画面と、積んだ下の設定の画面（sunder。なければ null）。重ねたドロワーの項目では、その下の設定の画面のもの。 */
export function settingsNow(): { settings: Settings | null; sunder: Settings | null; drawer: boolean } {
  const st = history.state as Entry;
  return { settings: settingsOf(st?.settings), sunder: sbackIn(st) ? settingsOf(st?.sunder) : null, drawer: st?.layer === "drawer" };
}

/** 設定の画面の「‹」。下に積んだ設定の画面（sunder）があれば、sback だけ戻ってそこに着き、なければ設定の画面を閉じる（closeSettings）。 */
export function backSettings(): void {
  const st = history.state as Entry;
  const n = sbackIn(st);
  if (!settingsOf(st?.sunder) || !n) return closeSettings();
  history.go(-n);
}

/** 設定の画面を閉じる（「‹」、レールで今の表示を押した）。積んだ数だけ戻り、分からなければ（読み直した後）設定の画面とドロワーの層を外して置き換える。 */
export function closeSettings(): void {
  const st = history.state as Entry;
  if (!settingsOf(st?.settings)) return;
  const n = sdepthIn(st);
  if (n) return history.go(-n);
  history.replaceState(null, "", location.pathname + location.search);
  notify();
}

/** 重ねたドロワーの層を外す。層にいれば戻るで外す（届いた popstate で描き直す）。 */
export function closeLayer(): void {
  if ((history.state as Entry)?.layer === "drawer") history.back();
}

/** 読み直したときに残っていたドロワーの層は、開いた形で始めないよう外す。 */
export function dropStaleLayer(): void {
  const st = history.state as Entry;
  if (st?.layer !== "drawer") return;
  // 記録の詳細を開いて積んだ数は残す（閉じるときに戻る数）。設定の画面の上に重ねていたら、設定の画面は開いたまま。
  // ドロワーの項目をその場で置き換えるので、戻る数（ドロワーの分を含む）もそのまま
  const s = settingsOf(st.settings);
  const next: Entry = s ? { ...(recordIn(st) ? { record: recordIn(st) } : {}), settings: s, sdepth: sdepthIn(st), ...sunderOf(st) } : recordIn(st) ? { record: recordIn(st) } : null;
  history.replaceState(next, "", location.pathname + location.search);
  notify();
}

/**
 * 積まずに開いていた記録の詳細（固定して開いた、アドレスで開いた）を、積んだ形にする。今の項目を詳細を外したアドレス base に置き換え、
 * その上に詳細を載せたアドレス href の項目を積む（固定を外れて重ねるか全面に出したとき、戻るで詳細を閉じる）。
 */
export function stackRecord(href: string, base: string): void {
  history.replaceState(withoutRecord(history.state as Entry), "", base);
  pushRecord(href);
}
