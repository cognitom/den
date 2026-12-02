import { expect, test } from "bun:test";
import { BUILD } from "../src/build.ts";
import { PANEL_BUILD, panelAssets } from "../src/panel.ts";

test("コンソールの JS と CSS は panel/ をまとめたもの", async () => {
  expect(panelAssets.css).toBe(await Bun.file("panel/panel.css").text());
  // まとめた結果は、panel/ の内容（文字列）を含み、縮めてある（名前は短くなり、文字列は二重引用符に揃う）
  const js = panelAssets.js;
  expect(js.trim().length).toBeGreaterThan(1000);
  for (const text of ["den-filter", "needs_reauth", 'online:"オンライン"']) expect(js).toContain(text);
  // 文脈（ctx）のキー（モジュールがほかのモジュールに見せる関数）は縮めても残る。共通のモジュールから import する定数と小さな関数、モジュールの中の値の名前で確かめる
  for (const name of ["STATE_LABEL", "scopedTo", "loadFeedTags", "stopMsgWatch", "followUntil", "teamRows"]) expect(js).not.toContain(name);
  // lit-html は本番版を入れる。開発版のマーク（dev mode の警告、警告の記録）がない
  expect(js).toContain("lit$");
  for (const mark of ["Lit is in dev mode", "litIssuedWarnings", "issueWarning"]) expect(js).not.toContain(mark);
  expect(panelAssets.version).toMatch(/^[0-9a-z]+$/);
});

test("コンソールの JS はバージョンを window.DEN_BUILD に入れる。build.panel は内容のバージョン（version）", () => {
  expect(panelAssets.build).toEqual({ ...BUILD, panel: panelAssets.version });
  expect(PANEL_BUILD).toEqual(panelAssets.build);
  const window: { DEN_BUILD?: unknown } = {};
  // 先頭の文だけを走らせて、まとめた JS が読む値を確かめる
  const head = panelAssets.js.split("\n")[0] ?? "";
  new Function("window", head)(window);
  expect(window.DEN_BUILD).toEqual(panelAssets.build);
  // version はバージョンを付ける前の内容から取る（ビルドし直して built_at が変わっても、内容が同じなら変わらない）
  const { css, js } = panelAssets;
  expect(panelAssets.version).toBe(Bun.hash(css + js.slice(head.length + 1)).toString(36));
});
