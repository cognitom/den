/** カスタムフィルターのファイル（`~/.config/den/` の `filter.md`・`filter.toml`・`filter.judge.jsonl`）の置き場所。 */

import { join } from "node:path";

/** コマンドフィルターのファイルの名前。`examples` は例の一覧、`rules` は例の一覧から作ったファイル、`judge` は判定の理由。 */
export const FILTER_FILES = { examples: "filter.md", rules: "filter.toml", judge: "filter.judge.jsonl" } as const;

/** `dir` の中のコマンドフィルターのファイルのパス。 */
export function filterPath(dir: string, kind: keyof typeof FILTER_FILES): string {
  return join(dir, FILTER_FILES[kind]);
}
