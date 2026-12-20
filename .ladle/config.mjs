// コンソール（console/）の部品の一覧（Ladle）。
// 開く: bun run parts（http://localhost:61000）。書き出す: bun run parts:build（dist/ladle/）。撮る: node test/panel/parts.mjs
// 明暗は Ladle のテーマ（html の data-theme。console/tokens.css が読む）で替える。
/** @type {import('@ladle/react').UserConfig} */
export default {
  stories: "console/**/*.stories.tsx",
  outDir: "dist/ladle",
  addons: {
    width: { enabled: true, options: { phone: 444, wide: 1440 }, defaultState: 0 },
    a11y: { enabled: false },
    msw: { enabled: false },
  },
};
