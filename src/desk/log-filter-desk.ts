// ログフィルターのコンソールのツール（`list_log_filter`・`set_log_filter`）の処理。一覧を返し、1 つの名前を on・off・既定に戻す。出すかの決め方は `log-filter.ts`。

import { currentLogFilter, filterRow, type LogChoice, type LogFilterRow } from "../filter/log-filter.ts";
import { SwitchFile, switchPath } from "../filter/switch-file.ts";
import { DenError } from "../state/errors.ts";
import type { State } from "../state/state.ts";
import { TOOLS_QUIET_MS } from "../transcript/transcript-read.ts";

/** `set_log_filter` で選べる値。`default` は行を消して既定に戻す。 */
const CHOICES = ["on", "off", "default"] as const;

/** 切り替えられない行（ほかの仕組みが出すツール）。 */
const FIXED_ROWS: readonly LogFilterRow[] = [
  { name: "Bash", kind: "tool", server: null, default: "on", choice: null, shown: true, example: "PR #85 を作成", toggleable: false },
  { name: "SendMessage", kind: "tool", server: null, default: "on", choice: null, shown: true, example: "den にメッセージ", toggleable: false },
];

/** `configDir` は設定のディレクトリ（`~/.config/den`）。 */
export type LogFilterDeskDeps = { state: State; configDir: string };

export class LogFilterDesk {
  private readonly file: SwitchFile;

  constructor(private readonly deps: LogFilterDeskDeps) {
    this.file = new SwitchFile(switchPath(deps.configDir, "log"));
  }

  /**
   * ログフィルターの一覧（`list_log_filter`）。切り替えられない行（Bash・SendMessage）と、ツールとスキルの一覧の名前（見つけた順）。
   * `learned_at` はツールとスキルを覚え終えた時刻（den が残したもの）。まだ覚えている間は覚え終える予定の時刻（一覧の表を作ってから 1 日）で、表をまだ作っていなければ null。
   * `learning` はまだ覚えている（覚え終えていない）か。
   */
  list(): { tools: LogFilterRow[]; learned_at: number | null; learning: boolean } {
    const { events } = this.deps.state.core;
    const state = events.toolsState();
    const learned = state?.learned_at ?? null;
    const choices = currentLogFilter(this.deps.configDir);
    return {
      tools: [...FIXED_ROWS, ...events.toolNames().map((name) => filterRow(name, choices))],
      learned_at: learned ?? (state === null ? null : state.created_at + TOOLS_QUIET_MS),
      learning: learned === null,
    };
  }

  /** ログフィルターの 1 つの名前を on・off・既定（`default`）にする（`set_log_filter`）。Bash と SendMessage は invalid。 */
  async set(name: unknown, choice: unknown): Promise<{ name: string; choice: LogChoice | null }> {
    if (typeof name !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(name)) throw new DenError("invalid", "name はツールかスキルの名前です");
    if (typeof choice !== "string" || !(CHOICES as readonly string[]).includes(choice)) throw new DenError("invalid", "choice は on・off・default のどれかです");
    if (FIXED_ROWS.some((row) => row.name === name)) throw new DenError("invalid", `${name} は切り替えられません`);
    const next = choice === "default" ? null : (choice as LogChoice);
    await this.file.set(name, next);
    return { name, choice: next };
  }
}
