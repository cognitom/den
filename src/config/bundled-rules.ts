/**
 * 同梱ルール（#1300）。場面ごとのルールの md（`prompts/rules/`）を den に組み込み、共有のメモリと同じ形で人格に届ける。
 * den はメモリの置き場所の `_den/<名前>.md` に md をそのまま置き、各リポジトリとサポートの `MEMORY.md` に 1 行ずつ並べる（`SharedMemory`）。
 * 文は den の版と一緒に変わるので、会議のツールでは書き換え・削除できず、メモリの容量にも数えない。
 */
import queueText from "../../prompts/rules/den-queue.md" with { type: "text" };
import questionsText from "../../prompts/rules/den-questions.md" with { type: "text" };
import reviewText from "../../prompts/rules/den-review.md" with { type: "text" };

/** 同梱ルールの 1 つ。`name` はファイル名から `.md` を除いたもの、`text` は md の中身（フロントマターに `title` と `description`）。 */
export type BundledRule = { name: string; text: string };

/** den が同梱するルール。`prompts/rules/` の md を足したら、ここにも足す。 */
export const BUNDLED_RULES: readonly BundledRule[] = [
  { name: "den-review", text: reviewText },
  { name: "den-questions", text: questionsText },
  { name: "den-queue", text: queueText },
];
