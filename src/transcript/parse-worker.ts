// コマンドとトランスクリプトの解析の Worker の入口（src/transcript/analyze.ts が作る）。まとめた実行ファイルにも入口として入れる（package.json の build）。
import { serveParser } from "./parse-job.ts";

serveParser();
