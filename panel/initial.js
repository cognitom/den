// コンソールの、ページに埋め込んだ最初の表示の内容（src/initial.ts が作り、src/site-page.ts の initialScript が置く）。
// 内容の当て方は load.js の applyInitial。ここでは読み出しと、開いた直後に呼ぶツールの答え（calls）の受け渡しだけを持つ。

/** 埋め込んだ内容を入れた script の id（src/site-page.ts の INITIAL_ID）。 */
const INITIAL_ID = 'den-initial';

/** 埋め込んだ内容。なければ（den が読めなかった、読めない JSON）null。読んだら script は外す（読み直しで同じ内容を当て直さない）。 */
export function readInitial() {
  const el = document.getElementById(INITIAL_ID);
  if (!el) return null;
  el.remove();
  try {
    const data = JSON.parse(el.textContent || '');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** 引数を、キーの順によらない文字列にする（答えを引くキー）。 */
function keyOf(name, input) {
  const sorted = value => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])]));
    return value;
  };
  return `${name}:${JSON.stringify(sorted(input ?? {}))}`;
}

/**
 * インターフェース（call・stream・logout）に、埋め込んだツールの答えを足す。同じツールを同じ引数で呼んだら、den に届けずに答えを返す（1 回だけ）。
 * 答えは最初の描画のためのもの。drop で捨てる（panel.js が最初の描画の後に捨て、その後の呼び出しは den に届ける）。
 * @param {import('./port.js').Port} port
 * @param {unknown} calls 埋め込んだ { name, input, result } の並び
 */
export function withAnswers(port, calls) {
  const held = new Map();
  for (const c of Array.isArray(calls) ? calls : []) {
    if (c && typeof c.name === 'string' && c.result && typeof c.result === 'object') held.set(keyOf(c.name, c.input), c.result);
  }
  return {
    ...port,
    call(tool, input, opts) {
      const key = keyOf(tool, input);
      if (held.has(key)) {
        const payload = held.get(key);
        held.delete(key);
        return Promise.resolve({ payload });
      }
      return port.call(tool, input, opts);
    },
    /** 残った答えを捨てる。 */
    drop() {
      held.clear();
    },
  };
}
