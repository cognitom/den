// 保存する好み。
// localStorage を使えない（プライベートのウィンドウ、止められたサイトのデータなど）ときは、読めば既定の値、書けば何もしない。
import { useCallback, useSyncExternalStore } from "react";
import { AXES, type View } from "./address.ts";

/** 保存する好み 1 つ。key は保存先、load は保存した字から読む（読めなければ undefined）、save は保存する字。 */
type Pref<T> = { key: string; fallback: T; load: (text: string) => T | undefined; save: (value: T) => string };

const loadFlag = (t: string) => (t === "true" ? true : t === "false" ? false : undefined);

/** リポジトリの一覧を、レールの右に並べたままにするか。並べられない幅では使わない。 */
export const REPO_PIN: Pref<boolean> = { key: "den-repos-pinned", fallback: true, load: loadFlag, save: String };
/** 記録の詳細を、列として中身の右に並べたままにするか。並べられない幅では使わない。 */
export const RECORD_PIN: Pref<boolean> = { key: "den-record-pinned", fallback: false, load: loadFlag, save: String };
/** 最後に見た軸（イシューか担当）。 */
export const REPO_AXIS: Pref<View> = { key: "den-axis", fallback: "issues", load: (t) => AXES.find((a) => a === t), save: (v) => v };

const listeners = new Set<() => void>();

function read<T>(pref: Pref<T>): T {
  try {
    const text = localStorage.getItem(pref.key);
    return (text !== null ? pref.load(text) : undefined) ?? pref.fallback;
  } catch {
    return pref.fallback;
  }
}

/** 好みを書く。値が変わったら、読んでいる部品を描き直させる。 */
export function write<T>(pref: Pref<T>, value: T): void {
  try {
    localStorage.setItem(pref.key, pref.save(value));
  } catch {
    return;
  }
  for (const f of listeners) f();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // ほかのタブで替えたときも合わせる
  addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    removeEventListener("storage", onChange);
  };
}

/** 好みの今の値と、書く関数。 */
export function usePref<T extends string | boolean>(pref: Pref<T>): [T, (value: T) => void] {
  const value = useSyncExternalStore(subscribe, () => read(pref));
  const set = useCallback((v: T) => write(pref, v), [pref]);
  return [value, set];
}
