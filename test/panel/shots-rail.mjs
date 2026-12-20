// リポジトリの画面とホームを撮る大きさと明暗（shots-panel2.mjs の rail と、shots-panel2-report.mjs が使う）。
//   444px（レールと一覧を重ねる）・883px・852px（レールだけを並べる）・1440px（レールと一覧を並べる）

const SIZES = [
  { width: 444, height: 858, options: { screen: { width: 444, height: 970 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2, hasTouch: true } },
  // 開いた折りたたみ端末を横に持った幅。883 と同じくレールだけを並べる（#1286）。横に持った形の上下の帯の高さは測っていないので、帯を除く前の高さのまま
  { width: 852, height: 883, options: { screen: { width: 852, height: 883 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2 } },
];
/** 撮る大きさと明暗（jobs.mjs が 1 つずつのテストに分け、同時に撮る）。 */
export const RAIL_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));
