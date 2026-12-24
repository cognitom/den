/**
 * 解析を差し替えた Worker。コマンドに `SLOW<ミリ秒>` があれば、その時間だけ解析を塞ぐ（同じコマンドは 1 回だけ）。`THROW` があれば例外を投げ、`CRASH` があれば Worker ごと落ちる。
 */

import { serveParser } from "../src/transcript/parse-job.ts";
import { TALK_PARSERS } from "../src/transcript/talk.ts";

let last: string | null = null;

function hold(command: string): void {
  if (command.includes("THROW")) throw new Error("壊れた入力\n2 行目");
  if (command.includes("CRASH")) process.exit(1);
  const match = /SLOW(\d+)/.exec(command);
  if (!match || command === last) return;
  last = command;
  const until = Date.now() + Number(match[1]);
  while (Date.now() < until) {
    // 塞ぐ
  }
}

serveParser({
  gitOps: (command) => (hold(command), TALK_PARSERS.gitOps(command)),
  rules: (command, set) => (hold(command), TALK_PARSERS.rules(command, set)),
  workTargets: (command) => (hold(command), TALK_PARSERS.workTargets(command)),
});
