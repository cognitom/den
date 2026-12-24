/**
 * parse-limits.test.ts の Worker。名前で受けた入力を組み立て、コマンドの解析をすべて走らせ、使った CPU の時間と結果を返す。
 */

import { gitOps, readCommands, scanMerges, workTargets } from "../src/transcript/github.ts";
import { prepareRules } from "../src/filter/rules.ts";

declare const self: Worker;

const INPUTS: Record<string, () => string> = {
  "open-substitutions": () => "gh pr merge " + "$(".repeat(20000),
  "closed-substitutions": () => "gh pr merge " + "$(".repeat(20000) + ")".repeat(20000),
  "sudo-prefixes": () => "sudo ".repeat(200000) + "x",
  "sudo-prefixes-under-limit": () => "sudo ".repeat(52000) + "x",
  "quoted-1mb": () => `echo '${"a".repeat(1 << 20)}'`,
  "quoted-under-limit": () => `gh pr merge 5 '${"a ".repeat((1 << 17) - 16)}'`,
};

self.onmessage = (event: MessageEvent<string>) => {
  const command = INPUTS[event.data]!();
  try {
    const start = process.threadCpuUsage();
    const readable = readCommands(command).readable;
    const scan = scanMerges(command);
    gitOps(command);
    workTargets(command);
    const shell = prepareRules(command);
    const used = process.threadCpuUsage(start);
    self.postMessage({ ok: true, ms: (used.user + used.system) / 1000, readable, unclear: scan.unclear, merges: scan.merges.length, shell: shell.length });
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) });
  }
};

self.postMessage("ready");
