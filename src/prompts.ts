/** プレースホルダーの形。`{{` と `}}` で囲まれたものすべてを検出し、名前の形（`\w+`）かは埋めるときに確かめる。 */
const HOLE = /\{\{([\s\S]*?)\}\}/g;

/** 段落の区切り（空行）。 */
const PARAGRAPH_BREAK = /\n[ \t]*\n\s*/;

/** md の文から、末尾の改行を除く。プレースホルダーのない md（`prompts/instructions.md` など）は、これだけを通してそのまま使う。 */
export function promptText(raw: string): string {
  return raw.replace(/\n+$/, "");
}

/**
 * 人格向けの文（`prompts/` の md）のプレースホルダーを埋める。md の中の `{{<名前>}}` がプレースホルダー。
 * 値が null のプレースホルダーがある段落（空行で区切ったまとまり）は、段落ごと落とす（あるときだけ添える段落）。段落は空行 1 つでつなぎ直す。
 * md の末尾の改行は文に含めない。差し込んだ値の中の `{{…}}` は埋めない。
 * 名前の形（`\w+`）でないプレースホルダー（`{{ den }}`・`{{previous-url}}` など）、値を渡していないプレースホルダー、md にない値は投げる（埋め残したプレースホルダーがそのまま人格に届かないように）。
 * 投げるのはその文を作るときだけ。呼ぶ側は、その文を使う操作だけを失敗にする。
 */
export function fillPrompt(template: string, values: Record<string, string | null>): string {
  const used = new Set<string>();
  const kept = promptText(template)
    .split(PARAGRAPH_BREAK)
    .filter((paragraph) => {
      let keep = true;
      for (const [hole, name] of paragraph.matchAll(HOLE)) {
        if (!/^\w+$/.test(name!)) throw new Error(`prompts: プレースホルダーの名前の形ではありません: ${hole}`);
        if (!Object.hasOwn(values, name!)) throw new Error(`prompts: プレースホルダー ${hole} の値がありません`);
        used.add(name!);
        if (values[name!] === null) keep = false;
      }
      return keep;
    });
  for (const name of Object.keys(values)) if (!used.has(name)) throw new Error(`prompts: プレースホルダー {{${name}}} がありません`);
  return kept.map((paragraph) => paragraph.replace(HOLE, (_, name: string) => values[name]!)).join("\n\n");
}
