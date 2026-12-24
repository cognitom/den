// コンソール（console/）の JS と CSS。ビルドのときにバイナリに埋め込み、作業ツリーの console/ は実行時に読まない。
// console/main.tsx を入口に bun build でまとめた結果。マクロなので、まとめるのは読み込み（bun test）とビルド（bun build --compile）のとき。
// JS の先頭で window.DEN_BUILD にバージョンを入れる。バージョンは den の本体と同じ BUILD に、コンソールの内容のバージョン（version）を console で足したもの。
import type { PanelBuildInfo } from "../maintenance/build-info.ts";
import { BUILD } from "../maintenance/build.ts";
import { bundleConsole } from "./panel-bundle.ts" with { type: "macro" };

const bundled = bundleConsole();
// version は URL に付けるバージョンで、バージョンを付ける前の内容から取る。同じ内容なら、ビルドし直しても（built_at が変わっても）変わらない
const version = Bun.hash(bundled.css + bundled.js).toString(36);

/**
 * den のバージョンと、埋め込んだコンソールの内容のバージョン。daemon.build と window.DEN_BUILD に使う。
 * panel にも同じ値を入れる。前のコンソール（panel/）を開いたままのページは panel が変わると読み直すので、入れ替えた後に一度読み直して今のコンソールになる。
 */
export const PANEL_BUILD: PanelBuildInfo = { ...BUILD, panel: version, console: version };

const head = `window.DEN_BUILD=${JSON.stringify(PANEL_BUILD)};\n`;

export const consoleAssets = { version, build: PANEL_BUILD, css: bundled.css, js: `${head}${bundled.js}` };
