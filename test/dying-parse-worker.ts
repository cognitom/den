// 読み込んでから 300 ms で終わる Worker。待っているあいだに落ちた Worker を作り直すかを確かめる。
import { serveParser } from "../src/transcript/parse-job.ts";

serveParser();
setTimeout(() => process.exit(0), 300);
