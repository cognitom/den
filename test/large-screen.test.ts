// 大きな画面（画面の長い辺が 1200px 以上で、コンソールを 0.875 倍で描く）のしきい値と、HTTP サーバーの head の script。
import { expect, test } from "bun:test";
import { LARGE_SCREEN, LARGE_SCREEN_SCRIPT } from "../src/web/site-page.ts";
import { LARGE_SCREEN as CONSOLE_LARGE_SCREEN } from "../console/layout.ts";

/** script を、決めた画面の大きさで走らせ、html に付いたマークを返す。 */
function marksOf(script: string, width: number, height: number): string[] {
  const classes: string[] = [];
  const document = { documentElement: { classList: { add: (c: string) => classes.push(c) } } };
  new Function("screen", "document", script)({ width, height }, document);
  return classes;
}

test("コンソールの JS（console/layout.ts）と HTTP サーバーの head の script は、同じしきい値で大きな画面を決める", () => {
  expect(CONSOLE_LARGE_SCREEN).toBe(LARGE_SCREEN);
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
  }
});
