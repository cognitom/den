/**
 * regex-limits.test.ts の Worker。名前で受けた意地悪な入力（10 万字ほど）を組み立て、外からの文字列に当てる処理を走らせ、かかった時間を返す。
 */

import { isRemoteUrl } from "../src/transcript/head.ts";
import { digestInput } from "../src/state/messages.ts";
import { redact } from "../src/transcript/redact.ts";
import { repoAt, trimSlashes } from "../src/config/repos.ts";
import { OutputState } from "../src/filter/rule-checks.ts";
import { addressesIn, addressKey, blockedDetail, stripRef, wrappedBody } from "../src/transcript/talk.ts";

declare const self: Worker;

const N = 100_000;

const CASES: Record<string, () => unknown> = {
  "redact-user-double": () => redact(`-u "${":".repeat(N)}`),
  "redact-user-single": () => redact(`-u '${":".repeat(N)}`),
  "remote-spaces": () => new OutputState(`remote:${" ".repeat(N)}x /pull/new/`).takeRemote(),
  "remote-suggested-spaces": () => new OutputState(`remote:${" ".repeat(N)}x`).takeSuggested(),
  "wrapped-unclosed": () => wrappedBody("<cross-session-message>".repeat(N / 23)),
  "wrapped-no-gt": () => wrappedBody(`${"<cross-session-message ".repeat(N / 23)}</cross-session-message>`),
  "wrapped-no-gt-at-all": () => wrappedBody("<cross-session-message ".repeat(N / 23)),
  "strip-ref-spaces": () => [stripRef(`x${" ".repeat(N)}y`), addressKey(`uds:x${" ".repeat(N)}y`)],
  "reason-unclosed": () => blockedDetail({}, "Reason: [".repeat(N / 9)),
  "reason-lines": () => blockedDetail({}, "Reason: [x\n".repeat(N / 11)),
  "uds-repeated": () => addressesIn("uds:".repeat(N / 4)),
  "digest-spaces": () => digestInput({ body: "", summary: null, from: "a", to: "b", history: [{ self: true, name: "a", digest: `x${" ".repeat(N)}y`, act: null, doer: null }] }),
  "remote-url-ats": () => isRemoteUrl("@".repeat(N)),
  "trailing-slashes": () => [trimSlashes(`/a${"/".repeat(N)}x`), repoAt(`/a${"/".repeat(N)}x`, [])],
};

self.onmessage = (event: MessageEvent<string>) => {
  try {
    const start = performance.now();
    CASES[event.data]!();
    self.postMessage({ ok: true, ms: performance.now() - start });
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) });
  }
};

self.postMessage("ready");
