// 列のカードを下に引いて読み直す（#1430）。イシューの画面の一覧・イシュー・PR の列が、カードをこれで包む（ログの列は包まない）。
// - 中身を一番上までスクロールした状態で下に引くと、カードだけが下にずれ、空いたところの中央に丸を出す。丸の中の矢は、引いた量に合わせて回る。
//   指では下へ引き（横に払う動きは列の並びに任せる。始めの位置より上へ戻したら、引くのをやめてふだんのスクロールに戻す）。
//   ホイールでは、px で回した量を返すとき（トラックパッドなど）だけ、一番上で上へ回し始めた分を引いた量にする（スクロールして一番上に着いた勢いでは引かない）。
// - REST より引いて離すと、丸の中を回る輪に替え、カードは REST だけずれたまま止めて onReload を待つ。読み終えたらカードを元に戻す。
//   読めなかったら（onReload が投げたら）、前の中身のまま戻し、failed の文をトーストで知らせる。REST に届かずに離したら、そのまま戻す。
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { ReloadIcon } from "./icons.tsx";
import { Spin } from "./Spin.tsx";
import { toast } from "./Toast.tsx";
import styles from "./PullReload.module.css";

/** 読み直す引いた量（px）で、読んでいる間にカードをずらしておく量。引ける量の上限。指の動きに対する引いた量の割合。 */
export const PULL_REST = 64, PULL_MAX = 120, PULL_RATE = 0.5;
/** 指の動きを、引く動きか横に払う動きかに決めるまでの動き（px）。 */
const SLOP = 6;
/** マウスとトラックパッドで、回すのが止まったとみなす時間（ms）。 */
const WHEEL_IDLE = 200;

/** target から box までのどれかが、上にスクロールしているか（一番上でなければ引かない）。 */
function scrolled(target: EventTarget | null, box: HTMLElement): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== box; el = el.parentElement) if (el.scrollTop > 0) return true;
  return false;
}

/**
 * カード（children）を包み、下に引いて読み直せるようにする。onReload は読み直し（読めなければ投げる）、failed は読めなかったときのトーストの文。
 * className は包む要素のクラス（置く所で、列の中の広がり方を決める）。off の間は引けない（一覧の列の「外から」のシートを開いている間）。
 */
export function PullReload({ onReload, failed, className, off = false, children }: { onReload: () => Promise<unknown>; failed: string; className?: string; off?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  /** d は引いた量（px）、drag は指かホイールで引いている最中、busy は読んでいる最中。 */
  const [st, setSt] = useState<{ d: number; drag: boolean; busy: boolean }>({ d: 0, drag: false, busy: false });
  const latest = useRef({ onReload, failed, off });
  latest.current = { onReload, failed, off };
  const state = useRef(st);
  state.current = st;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let alive = true;
    const set = (next: typeof st) => {
      state.current = next;
      if (alive) setSt(next);
    };
    const release = () => {
      const { d, busy } = state.current;
      if (busy) return;
      if (d < PULL_REST) return set({ d: 0, drag: false, busy: false });
      set({ d: PULL_REST, drag: false, busy: true });
      const { onReload, failed } = latest.current;
      Promise.resolve()
        .then(onReload)
        .catch(() => alive && toast(failed))
        .finally(() => set({ d: 0, drag: false, busy: false }));
    };
    // 指。引くと決めたら、touchmove を止めて（列の並びの横の動きとスクロールをさせずに）カードを動かす
    let touch: { x: number; y: number; mode: "pull" | null } | null = null;
    const onStart = (e: TouchEvent) => {
      touch = !latest.current.off && !state.current.busy && e.touches.length === 1 && !scrolled(e.target, el) ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, mode: null } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!touch || e.touches.length !== 1) return;
      const dx = e.touches[0]!.clientX - touch.x, dy = e.touches[0]!.clientY - touch.y;
      if (!touch.mode) {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (dy <= 0 || Math.abs(dx) >= dy) {
          touch = null;
          return;
        }
        touch.mode = "pull";
      }
      // 始めの位置より上へ戻したら、引くのをやめてふだんのスクロールに戻す
      if (dy < 0) {
        touch = null;
        set({ d: 0, drag: false, busy: false });
        return;
      }
      if (e.cancelable) e.preventDefault();
      set({ d: Math.min(PULL_MAX, dy * PULL_RATE), drag: true, busy: false });
    };
    const onEnd = (e: TouchEvent) => {
      if (!touch || e.touches.length) return;
      const pulled = touch.mode === "pull";
      touch = null;
      if (pulled) release();
    };
    // 指の動きをブラウザが取り上げたら、読み直さずにずれを戻すだけ
    const onCancel = () => {
      const pulled = touch?.mode === "pull";
      touch = null;
      if (pulled && !state.current.busy) set({ d: 0, drag: false, busy: false });
    };
    // マウスとトラックパッド。回し始めたときに一番上にいて、上へ回したときだけ引く
    let wheel = { at: -Infinity, on: false };
    let idle: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      // px で回した量を返すとき（トラックパッドなど）だけ。行やページで数えるホイールでは引かない
      if (state.current.busy || e.ctrlKey || e.deltaMode !== 0) return;
      const now = performance.now();
      const dy = e.deltaY;
      if (now - wheel.at > WHEEL_IDLE) wheel = { at: now, on: !latest.current.off && dy < 0 && Math.abs(e.deltaX) < Math.abs(dy) && !scrolled(e.target, el) };
      wheel.at = now;
      if (!wheel.on) return;
      const d = Math.max(0, Math.min(PULL_MAX, state.current.d - dy * PULL_RATE));
      // 引いた分を戻しきったら、その先はふだんのスクロール
      if (d === 0 && dy > 0) {
        wheel.on = false;
        set({ d: 0, drag: false, busy: false });
        return;
      }
      e.preventDefault();
      set({ d, drag: true, busy: false });
      clearTimeout(idle);
      idle = setTimeout(() => {
        wheel.on = false;
        release();
      }, WHEEL_IDLE);
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onCancel, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      alive = false;
      clearTimeout(idle);
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const { d, drag, busy } = st;
  // 丸は、空いたところの中央（引いた量の半分）に置き、引き始めは薄く出す。戻るときは、カードと一緒に動きながら消える
  const style = { "--pull": `${d}px`, "--pull-o": `${busy ? 1 : Math.min(1, d / (PULL_REST * 0.6))}`, "--pull-turn": `${(d / PULL_REST) * 300}deg` } as CSSProperties;
  return (
    <div ref={box} className={className ? `${styles.pull} ${className}` : styles.pull} style={style} data-testid="pull" data-pull={busy ? "busy" : d > 0 ? "pull" : undefined} data-drag={drag || undefined}>
      <div className={styles.ring} data-testid="pull-ring" role={busy ? "status" : undefined} aria-label={busy ? "読み直しています" : undefined} aria-hidden={busy ? undefined : true}>
        {busy ? <Spin className={styles.spin} /> : <span className={styles.arrow}><ReloadIcon /></span>}
      </div>
      {children}
    </div>
  );
}
