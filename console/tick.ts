// 時刻の字（「n分前」「n 分前から」「まもなく」）を、den から届かなくても進める描き直し（30 秒ごと）。
// 使う画面を出している間だけ動く。
import { useEffect, useState } from "react";

export const TICK = 30e3;

/** 出している間、TICK ごとに描き直させる。 */
export function useTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), TICK);
    return () => clearInterval(timer);
  }, []);
}
