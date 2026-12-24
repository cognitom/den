// MCP のエンドポイントの初めのあいさつ（`initialize`）のレスポンス。den の MCP のエンドポイントと、den に届かないときの `den mcp` の両方が返す。

import instructions from "../../prompts/instructions.md" with { type: "text" };
import { promptText } from "../config/prompts.ts";

/** 対応する MCP のバージョン。先頭が最新。 */
export const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

/** `initialize` のレスポンスの `instructions`。セッションの始まりに渡る、den が起動した人格が毎回読む指示（`prompts/instructions.md`）。場面ごとの細部は同梱ルール、ツールの使い方はツールの説明に書く。 */
export const INSTRUCTIONS = promptText(instructions);

/** `initialize` のレスポンス。求められたバージョンが対応するバージョンならそれを、ほかは最新を返す。 */
export function initializeResult(params: { protocolVersion?: unknown }) {
  const asked = params.protocolVersion;
  return {
    protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[0],
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: "den", version: "0.1.0" },
    instructions: INSTRUCTIONS,
  };
}
