import { expect, test } from "bun:test";
import { contextSource, exampleSources, splitItems, unwrapSource } from "../src/filter/rules-build.ts";
import { BUNDLED_EXAMPLES } from "../src/filter/rules-cli.ts";
import { parseExamples } from "../src/filter/rules-md.ts";
import { BUNDLED_RULES, loadRules, readRuleFile } from "../src/filter/rules.ts";

const list = parseExamples(BUNDLED_EXAMPLES);
const bundled = loadRules(BUNDLED_RULES, null);
const items = splitItems(BUNDLED_RULES);

/** 項目の名前と、書いたハッシュ・rules/filter.md から求めたハッシュ。 */
function pairs(): { name: string; written: string | null; wanted: string | undefined }[] {
  const rules = exampleSources(list);
  return items.order.flatMap((name) => {
    const { source } = items.items.get(name)!;
    if (name.startsWith("rule ")) return [{ name, written: source, wanted: rules.get(name.slice("rule ".length)) }];
    if (name.startsWith("unwrap ")) {
      const unwrap = bundled.unwraps.get(name.slice("unwrap ".length));
      return [{ name, written: source, wanted: unwrap && unwrapSource(list, unwrap) }];
    }
    return [];
  });
}

test("標準フィルターの頭と全項目の source は、今の rules/filter.md から求めたハッシュ（den filter build が例の変わらない項目を作り直さない）", () => {
  expect(readRuleFile(BUNDLED_RULES)?.source).toBe(contextSource(BUNDLED_EXAMPLES));
  const found = pairs();
  expect(found.filter((pair) => pair.name.startsWith("rule ")).length).toBeGreaterThan(0);
  expect(found.filter((pair) => pair.written !== pair.wanted)).toEqual([]);
});
