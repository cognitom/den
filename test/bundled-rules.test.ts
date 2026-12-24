// 同梱ルール（#1300）が prompts/rules/ の md をすべて組み込み、どれもタイトルと要点を持つことを確かめる。
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { BUNDLED_RULES } from "../src/config/bundled-rules.ts";
import { parseFrontmatter } from "../src/config/shared-memory.ts";

const RULES = join(import.meta.dir, "..", "prompts", "rules");

test("prompts/rules/ の md をすべて、ファイル名の名前で、md のまま組み込む", async () => {
  const files = (await readdir(RULES)).filter((name) => name.endsWith(".md")).sort();
  expect(BUNDLED_RULES.map((rule) => `${rule.name}.md`).sort()).toEqual(files);
  for (const rule of BUNDLED_RULES) expect(rule.text).toBe(await Bun.file(join(RULES, `${rule.name}.md`)).text());
});

test("どの同梱ルールも、フロントマターにタイトルと要点を持ち、本文がある", () => {
  for (const rule of BUNDLED_RULES) {
    const { fields, body } = parseFrontmatter(rule.text);
    expect({ name: rule.name, title: !!fields.title, description: !!fields.description, body: body.trim().length > 0 }).toEqual({ name: rule.name, title: true, description: true, body: true });
  }
});
