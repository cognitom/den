// コンソールの JS と CSS。ビルドのときにバイナリに埋め込み、作業ツリーの panel/ は実行時に読まない。
// JS は panel/panel.js を入口に bun build でまとめた結果。マクロなので、まとめるのは読み込み（bun test）とビルド（bun build --compile）のとき。
// JS の先頭で window.DEN_BUILD にバージョンを入れる。バージョンは den の本体と同じ BUILD に、コンソールの内容のバージョン（version）を panel で足したもの。
import css from "../panel/panel.css" with { type: "text" };
import type { PanelBuildInfo } from "./build-info.ts";
import { BUILD } from "./build.ts";
import { bundlePanel } from "./panel-bundle.ts" with { type: "macro" };

const bundled = bundlePanel();
// version はバージョンを付ける前の内容から取る。同じ内容なら、ビルドし直しても（built_at が変わっても）変わらない
const version = Bun.hash(css + bundled).toString(36);

/** den のバージョンと、埋め込んだコンソールの内容のバージョン。daemon.build と window.DEN_BUILD に使う。 */
export const PANEL_BUILD: PanelBuildInfo = { ...BUILD, panel: version };

const js = `window.DEN_BUILD=${JSON.stringify(PANEL_BUILD)};\n${bundled}`;

export const panelAssets = { version, build: PANEL_BUILD, css, js };
