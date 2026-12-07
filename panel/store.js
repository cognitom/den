// コンソールの状態を 1 つのただのオブジェクトに持つ。変えるときは必ず set を通す。
// set は浅く混ぜたあと、描き直しを 1 回だけ予約する。同じ処理の中で何度呼んでも、描き直しは 1 回にまとまる。
// 購読や依存の追跡は持たない。描き直しでは毎回すべての区域を描く。

/**
 * 保存する好みの表の 1 行。
 * @typedef {{ field: string, key: string | (() => string), load: (text: string | null) => unknown, save: (value: any) => string | undefined }} Persisted
 * key は保存先のキー。関数なら読み書きのたびに呼ぶ（表示する人格ごとのキー）。
 * load は保存された文字列から値を出す。使えない値なら undefined を返し、初めの値のままにする。
 */
const keyOf = p => typeof p.key === 'function' ? p.key() : p.key;

/** localStorage を読み書きする、ただ 1 か所。使えない（プライベートのウィンドウ、止められたサイトのデータなど）ときは何もしない。 */
export function storage(fn) {
  try {
    return fn(globalThis.localStorage);
  } catch (e) {
    return undefined;
  }
}

/**
 * @template {object} T
 * @param {T} initial 初めの状態。このオブジェクトをそのまま state にする。
 * @param {{ persist?: Persisted[], render: () => void }} opts
 * @returns {{ state: T, set: (patch: Partial<T>, opts?: { save?: boolean }) => void, reread: (fields: string[]) => Partial<T> }}
 */
export function createStore(initial, { persist = [], render }) {
  const state = initial;

  /** 表の 1 行を今のキーで読む。使えなければ undefined。 */
  const read = p => storage(ls => p.load(ls.getItem(keyOf(p))));

  // 起動のときに表から 1 回だけ読む
  for (const p of persist) {
    const value = read(p);
    if (value !== undefined) state[p.field] = value;
  }

  let scheduled = false;
  function flush() {
    scheduled = false;
    render();
  }

  /**
   * 浅く混ぜる。表に載った値が patch にあり、保存されている文字列と違うときだけ書く。
   * 比べるのは書く直前の localStorage の値（den-filter のようにコンソールをまたいで同じキーは、ほかのコンソールが書き換えていることがある）。
   * save が false なら保存しない（アドレスから入れたペインのように、人が選んだのではない値）。
   */
  function set(patch, { save = true } = {}) {
    Object.assign(state, patch);
    for (const p of save ? persist : []) {
      if (!(p.field in patch)) continue;
      const text = p.save(state[p.field]);
      // save が undefined を返したら保存しない（今は保存しない値）
      if (text === undefined) continue;
      const key = keyOf(p);
      storage(ls => { if (ls.getItem(key) !== text) ls.setItem(key, text); });
    }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  }

  /**
   * 表に載った値を今のキーで読み直す（表示する人格を差し替えたとき）。読めた値だけを持つ patch を返す。state は変えない。
   * @param {string[]} fields
   */
  function reread(fields) {
    const patch = {};
    for (const p of persist) {
      if (!fields.includes(p.field)) continue;
      const value = read(p);
      if (value !== undefined) patch[p.field] = value;
    }
    return patch;
  }

  return { state, set, reread };
}
