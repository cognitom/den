// 大きな画面（画面の長い辺が 1200px 以上で、コンソールを 0.875 倍で描く）のしきい値と、HTTP サーバーの head の script。
import { expect, test } from "bun:test";
import { LARGE_SCREEN, LARGE_SCREEN_SCRIPT, panelScript } from "../src/site-page.ts";

/** script を、決めた画面の大きさで走らせ、html に付いたマークを返す。 */
function marksOf(script: string, width: number, height: number): string[] {
  const classes: string[] = [];
  const document = { documentElement: { classList: { add: (c: string) => classes.push(c) } } };
  const window: Record<string, unknown> = {};
  new Function("screen", "document", "window", script)({ width, height }, document, window);
  return classes;
}

test("コンソールの JS（panel/common.js）と HTTP サーバーの head の script は、同じしきい値で大きな画面を決める", async () => {
  // common.js は読んだときに window を見るので、panel-store.test.ts と同じ形の代用品を置いて読む
  const w = globalThis as { window?: unknown };
  const had = "window" in w;
  if (!had) w.window = { DEN_SCOPE: "den--a", matchMedia: () => ({ matches: false }) };
  try {
    const common = await import("../panel/common.js");
    expect(common.LARGE_SCREEN).toBe(LARGE_SCREEN);
  } finally {
    if (!had) delete w.window;
  }
  expect(LARGE_SCREEN).toBe(1200);
});

test("head の script は、画面の長い辺が 1200px 以上なら den-large を付ける。縦向きでも横向きでも同じ", () => {
  for (const [width, height, large] of [
    [1440, 960, true],
    [1280, 800, true],
    [800, 1280, true],
    [1200, 700, true],
    [1199, 700, false],
    [412, 915, false],
    [915, 412, false],
  ] as const) {
    expect(marksOf(LARGE_SCREEN_SCRIPT, width, height)).toEqual(large ? ["den-large"] : []);
    // コンソールのページの script（id とエンドポイントを入れる）も、先頭で同じマークを付ける
    expect(marksOf(panelScript("den"), width, height)).toEqual(large ? ["den-large"] : []);
  }
});

test("コンソールのページの script は、id の < を逃がし、マークを付けるコードはそのまま走る", () => {
  const script = panelScript("a</script><b");
  expect(script).not.toContain("<");
  expect(script.startsWith(LARGE_SCREEN_SCRIPT)).toBe(true);
  const window: Record<string, unknown> = {};
  const classes: string[] = [];
  new Function("screen", "document", "window", script)({ width: 1440, height: 960 }, { documentElement: { classList: { add: (c: string) => classes.push(c) } } }, window);
  expect(classes).toEqual(["den-large"]);
  expect(window.DEN_SCOPE).toBe("a</script><b");
  expect(window.DEN_WEB).toMatchObject({ page: "/p/" });
});
