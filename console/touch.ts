// 指で触れている間の印。横に並ぶ列の帯（担当の画面の OneStrip と列の並び、ホームの OneColumn、イシューの画面の 1 列）が、指を置いている間は列に合わせ直さないために持つ。
// 指を離したことは、並びでなく指を置いた要素で受ける。カードの上から払うと、指を置いた要素（記録の行や吹き出し）が描き直しで差し替わることがあり、
// 外れた要素の touchend は並びへ届かないため。指ごとに置いた要素で待ち、全部の指が離れたら外す。
// 触れている間は document でも待つ（最後に離した指が並びの外、下のタブなどに置いた指でも、印を外す）。
// 帯の横の動きの向き（useDrift）も持つ。続けて払うとき、前の払いが止まる前に置いた指を、前の払いが止まる列からの払いとして数えるため（#1386）。
import { type MutableRefObject, useEffect, useRef } from "react";

export type Touching = {
  /** 指を置いているか。 */
  on: boolean;
  /** 並びの touchstart で呼ぶ（capture でも bubble でもよい）。 */
  start: (e: { target: EventTarget }) => void;
  /** 指を置いていないことにする（受け手も外す）。 */
  done: () => void;
};

export type Drift = {
  /** 帯の scroll で、今の横の位置を渡す。最後に動いた向きを覚える。 */
  seen: (left: number) => void;
  /**
   * 指を離した後、帯が止まる前にまた指を置いたときに、前の払いで止まる列が、前に指を置いた列から何列先か（-1〜1）。
   * moved は前に指を置いた列から動いた列の数（小数）。最後に動いた向きの先の列に止まるとみる（惰性や止まりの待ちの間に次の払いを始めても、その列から数える）。
   */
  ahead: (moved: number) => number;
};

/** 帯の横の動きの向き（Drift）。 */
export function useDrift(): Drift {
  const ref = useRef<Drift | null>(null) as MutableRefObject<Drift | null>;
  if (!ref.current) {
    let last: number | null = null, dir = 0;
    ref.current = {
      seen: (left) => {
        if (last !== null && Math.abs(left - last) >= 0.5) dir = Math.sign(left - last);
        last = left;
      },
      ahead: (moved) => {
        const n = dir > 0 ? Math.ceil(moved - 0.05) : dir < 0 ? Math.floor(moved + 0.05) : Math.round(moved);
        return Math.max(-1, Math.min(1, n));
      },
    };
  }
  return ref.current;
}

/** 指で触れている間の印。lifted は全部の指が離れたときに呼ぶ（描いた時点でなく今の関数を呼ぶ）。 */
export function useTouching(lifted?: () => void): Touching {
  const latest = useRef(lifted);
  latest.current = lifted;
  const ref = useRef<Touching | null>(null) as MutableRefObject<Touching | null>;
  if (!ref.current) {
    const targets = new Set<EventTarget>();
    const TYPES = ["touchend", "touchcancel"];
    const off = () => {
      for (const t of targets) for (const type of TYPES) t.removeEventListener(type, lift);
      targets.clear();
      for (const type of TYPES) document.removeEventListener(type, lift, { capture: true });
    };
    const lift = (ev: Event) => {
      if ((ev as TouchEvent).touches.length) return;
      off();
      t.on = false;
      latest.current?.();
    };
    const t: Touching = {
      on: false,
      start: (e) => {
        if (!t.on) for (const type of TYPES) document.addEventListener(type, lift, { capture: true, passive: true });
        t.on = true;
        if (targets.has(e.target)) return;
        targets.add(e.target);
        for (const type of TYPES) e.target.addEventListener(type, lift, { passive: true });
      },
      done: () => {
        off();
        t.on = false;
      },
    };
    ref.current = t;
  }
  const t = ref.current;
  // 出すのをやめたら、受け手を外す
  useEffect(() => () => t.done(), [t]);
  return t;
}
