import { expect, test } from "bun:test";
import { BUILD } from "../src/maintenance/build.ts";
import { consoleAssets, PANEL_BUILD } from "../src/web/panel.ts";

test("コンソールの JS と CSS は console/ をまとめたもの。CSS は色と寸法の変数と CSS Modules を含む", async () => {
  const { js, css, version } = consoleAssets;
  expect(js.trim().length).toBeGreaterThan(1000);
  for (const text of ["den から応答がありません", "den-repos-pinned", "needs_reauth"]) expect(js).toContain(text);
  // React は本番版を入れる（開発版の警告の文がない）
  for (const mark of ["react-dom.development", "Warning: "]) expect(js).not.toContain(mark);
  // 色と寸法は console/tokens.css の変数。CSS Modules のクラスの名前は、名前の後ろに印を付けて画面ごとに分ける。html の印（den-dock など）は名前のまま
  expect(css).toContain("--ground:");
  expect(css).toMatch(/\.drawer_[\w-]+\{/);
  expect(css).toMatch(/\.den-dock \.drawer_[\w-]+\{/);
  // version はバージョンを付ける前の内容から取る（ビルドし直して built_at が変わっても、内容が同じなら変わらない）
  const head = js.split("\n")[0] ?? "";
  expect(version).toMatch(/^[0-9a-z]+$/);
  expect(version).toBe(Bun.hash(css + js.slice(head.length + 1)).toString(36));
});

test("コンソールの JS は先頭で window.DEN_BUILD を入れる。build.console は内容のバージョンで、build.panel も同じ値（前のコンソールを開いたままのページを読み直させる）", () => {
  expect(PANEL_BUILD).toEqual({ ...BUILD, console: consoleAssets.version, panel: consoleAssets.version });
  expect(consoleAssets.build).toEqual(PANEL_BUILD);
  const window: { DEN_BUILD?: unknown } = {};
  // 先頭の文だけを走らせて、まとめた JS が読む値を確かめる
  new Function("window", consoleAssets.js.split("\n")[0] ?? "")(window);
  expect(window.DEN_BUILD).toEqual(PANEL_BUILD);
});
