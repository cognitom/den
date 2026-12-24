// 人格向けの文（prompts/ の md）のプレースホルダーの埋め方と、文の形を確かめる（#525）。文面は md だけで直せるよう、字面は固定しない。
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import liaisonText from "../prompts/liaison.md" with { type: "text" };
import supportWakeText from "../prompts/support-wake.md" with { type: "text" };
import { LIAISON_CHIRPS, LIAISON_HELLO, liaisonPrompt } from "../src/config/liaison.ts";
import { INSTRUCTIONS } from "../src/mcp/mcp-init.ts";
import { morningPrompt, oyasumiPrompt } from "../src/desk/nap-desk.ts";
import { STALL_TEXT } from "../src/desk/notice-desk.ts";
import { NAP_TEXT } from "../src/state/notice-queue.ts";
import { fillPrompt, promptText } from "../src/config/prompts.ts";
import { SUPPORT_HELLO, SUPPORT_MORNING, SUPPORT_SKILL, supportNotes, supportPrompt, supportWakePrompt } from "../src/config/support.ts";

const PROMPTS = join(import.meta.dir, "..", "prompts");
const HOLE = /\{\{[\s\S]*?\}\}/;

test("プレースホルダー: 値で埋め、差し込んだ値の中のプレースホルダーは埋めない", () => {
  expect(fillPrompt("a {{x}} b {{x}}\n{{y}}\n", { x: "{{y}}", y: "$&$1" })).toBe("a {{y}} b {{y}}\n$&$1");
});

test("プレースホルダー: 値が null のプレースホルダーがある段落は段落ごと落とし、残りの段落を空行 1 つでつなぐ", () => {
  expect(fillPrompt("u: {{u}}\nnext line\n\n\nbody {{b}}\n\nend\n", { u: null, b: "1" })).toBe("body 1\n\nend");
  expect(fillPrompt("head\n\nu: {{u}}\n", { u: null })).toBe("head");
});

test("プレースホルダー: 名前の形でないプレースホルダー、値のないプレースホルダー、プレースホルダーのない値は投げる", () => {
  expect(() => fillPrompt("a {{ den }}", { den: "x" })).toThrow();
  expect(() => fillPrompt("a {{previous-url}}", {})).toThrow();
  expect(() => fillPrompt("a {{}}", {})).toThrow();
  expect(() => fillPrompt("a {{x}}", {})).toThrow();
  expect(() => fillPrompt("a", { x: "1" })).toThrow();
  // 落とす段落の書き損じも検出する
  expect(() => fillPrompt("{{u}} {{bad name}}\n\nb", { u: null })).toThrow();
});

test("prompts/ の md は、段落の途中で改行しない（リストの行は除く）", async () => {
  for (const name of (await readdir(PROMPTS, { recursive: true })).filter((name) => name.endsWith(".md"))) {
    // 同梱ルール（prompts/rules/）のフロントマターは、段落に数えない
    const text = promptText(await Bun.file(join(PROMPTS, name)).text()).replace(/^---\n[\s\S]*?\n---\n+/, "");
    for (const paragraph of text.split(/\n[ \t]*\n\s*/)) {
      const lines = paragraph.split("\n");
      if (lines.length > 1) expect({ name, lines: lines.filter((line) => !/^(- |\d+\. )/.test(line)).slice(1) }).toEqual({ name, lines: [] });
    }
  }
});

test("プレースホルダーのない文は md の文そのまま（末尾の改行を除く）", () => {
  for (const text of [INSTRUCTIONS, NAP_TEXT, STALL_TEXT, SUPPORT_HELLO, SUPPORT_MORNING, LIAISON_HELLO]) {
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(HOLE);
    expect(text.endsWith("\n")).toBe(false);
  }
});

test("サポートの最初の指示とスキルの使い方の注意に、den の実行ファイルとスキルの名前を差し込む", () => {
  const den = "/home/u/my den/$HOME/{{den}}";
  const notes = supportNotes(den);
  expect(notes).toContain(`\`${SUPPORT_SKILL}\``);
  expect(notes).toContain(`\`${den}\``);
  const prompt = supportPrompt(den);
  expect(prompt).toContain(`\`${den} doctor --json\``);
  expect(prompt).toContain(`\`${SUPPORT_SKILL}\``);
  // 最初の指示は、依頼の段落に続けて注意の段落
  expect(prompt.endsWith(`\n\n${notes}`)).toBe(true);
  expect(prompt.replaceAll(den, "")).not.toMatch(HOLE);
});

test("ひと眠りから起こすときの指示に、日記のファイルを差し込む", () => {
  const file = "/tmp/$1 {{diary}}.md";
  const prompt = oyasumiPrompt(file);
  expect(prompt).toContain(` ${file} `);
  expect(prompt).not.toContain("\n");
  expect(prompt.endsWith("。")).toBe(true);
});

test("ひと眠りから起こすときのあいさつは、前のセッションの URL があれば上に行を添え、なければあいさつだけ", () => {
  expect(morningPrompt(null)).toBe("おはようございます。");
  const url = "https://claude.ai/code/session_01abc";
  expect(morningPrompt(url)).toBe(`前のセッション: ${url}\n\nおはようございます。`);
});

test("サポートをひと眠りで起こすときの指示に、日記のファイルを差し込み、前のセッションの URL があれば先頭の段落に添え、スキルの使い方の注意を足す", () => {
  const file = "/tmp/$1 {{diary}}.md";
  const den = "/opt/den";
  const notes = supportNotes(den);
  const plain = supportWakePrompt(file, null, den);
  expect(plain).toContain(` ${file} `);
  expect(plain.endsWith(`\n\n${notes}`)).toBe(true);
  expect(plain.slice(0, -notes.length - 2)).not.toContain("\n");
  const url = "https://claude.ai/code/session_01abc";
  const [head, ...rest] = supportWakePrompt(file, url, den).split("\n\n");
  expect(head).toContain(url);
  expect(rest.join("\n\n")).toBe(plain);
  // 起動したときと同じ今できることを示させる
  const choices = supportPrompt(den).match(/今できること（[^）]+）/)?.[0];
  expect(choices).toBeTruthy();
  expect(plain).toContain(choices!);
  // スキルが見つからないときのプロンプトも、起動の指示と同じく差し込む
  expect(plain).toContain(`\`${SUPPORT_SKILL}\``);
  expect(plain).toContain(`\`${den} doctor --json\``);
  for (const hole of ["{{skill}}", "{{den}}"]) expect(supportWakeText).toContain(hole);
});

test("連絡係への指示に、待機スクリプトのファイルとさえずりの候補を差し込む", () => {
  const prompt = liaisonPrompt();
  expect(prompt).toContain("`sh notices.sh`");
  for (const c of LIAISON_CHIRPS) expect(prompt).toContain(`「${c}」`);
  expect(prompt).not.toMatch(HOLE);
  for (const hole of ["{{script}}", "{{chirps}}"]) expect(liaisonText).toContain(hole);
});
