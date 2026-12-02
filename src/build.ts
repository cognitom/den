// 今動いている den のバージョン。マクロなので、値はビルドのとき（bun test では読み込むとき）に決まる。
import { buildInfo } from "./build-info.ts" with { type: "macro" };

export const BUILD = buildInfo();
