/**
 * コンソールの「コマンドフィルター」の画面が使うツールの内容（#612）。
 * - 標準フィルターの一覧（`list_filters`）: den に付いてくる例の一覧（`rules/filter.md`）を読み分けた結果（`parseExamples`）と、OFF にした `:id`（`command.switch`）を返す。コンソールは Markdown を読まない。
 * - 標準フィルターの ON/OFF（`set_filter_off`）: `command.switch` に `off <:id>` の行を書く・消す。den は `command.switch` の更新時刻を見て読み直すので、すぐ効く。
 * - カスタムフィルター（`get_custom_filter`・`save_custom_filter`）: `~/.config/den/filter.md` を読み書きし、保存したら裏で `den filter build --user` と同じ処理で
 *   `filter.toml` を作り直す。`den filter --check` と同じ確かめを通ったときだけ入れ替え、外れがあれば前の `filter.toml` のまま残して外れた行を返す。
 */

import { mkdir, stat } from "node:fs/promises";
import { DenError } from "../state/errors.ts";
import { filterPath } from "../filter/filter-files.ts";
import { SwitchFile, switchPath } from "../filter/switch-file.ts";
import { type BuildOptions, type BuildResult, buildRules } from "../filter/rules-build.ts";
import { readOptional as readText } from "../config/fs-util.ts";
import { BUNDLED_EXAMPLES, checkList, FILTER_NAMES, readOffList } from "../filter/rules-cli.ts";
import { type ExampleFailure, type ExampleList, parseExamples } from "../filter/rules-md.ts";
import { BUNDLED_RULES, errorText, loadRules, parseOffList } from "../filter/rules.ts";

/** 保存できるカスタムフィルターの例の一覧の大きさの上限（字の数）。 */
export const CUSTOM_FILTER_MAX = 1_000_000;

/** 作り直しの外れ 1 件。`line` は例の一覧の行番号（1 から。分からなければ null）、`lines` はそこから続く行の数（色を付ける行）。`text` は理由の文。 */
export type FilterMiss = { line: number | null; lines: number; text: string };

/**
 * カスタムフィルターの作り直しの様子。`state` は idle（den を起動してから保存していない）・stale（起動してから保存しておらず、filter.md が filter.toml より新しい。作り直しの途中で起動し直したなど）・building・ok（入れ替えた）・failed（前の `filter.toml` のまま）。
 * `failures` は外れた例と例の一覧の問題、`error` は作り直せなかった理由（外れのほか）。時刻はエポックからのミリ秒。
 */
export type FilterBuild = { state: "idle" | "stale" | "building" | "ok" | "failed"; started_at: number | null; finished_at: number | null; failures: FilterMiss[]; error: string | null };

/** `list_filters` の 1 件。例の一覧の記録（`###`・`####`）ごと。 */
export type FilterEntryView = {
  id: string;
  extends: string | null;
  heading: string;
  section: string;
  commands: Array<{ command: string; output: string | null }>;
  negatives: Array<{ reason: string; commands: Array<{ command: string }> }>;
};

export type FilterDeskOptions = {
  /** 設定のディレクトリ（`~/.config/den`）。 */
  configDir: string;
  /** `filter.toml` を作る。既定は `den filter build --user` と同じ `buildRules`（Sonnet の `claude -p`）。テストで差し替える。 */
  build?: (options: BuildOptions) => Promise<BuildResult>;
  now?: () => number;
  /** 作り直しの進み具合の 1 行。既定は den のログ。 */
  log?: (line: string) => void;
};

/** 標準フィルターの例の一覧を読み分けた結果（付いてくるものなので、1 回だけ読む）。 */
let bundled: ExampleList | null = null;
const bundledList = () => (bundled ??= parseExamples(BUNDLED_EXAMPLES));

/** 外れた例を、コンソールに出す 1 行にする。見出しの文と出た文を「」で示す。 */
export function missText(failure: ExampleFailure): string {
  const quote = (texts: readonly string[]) => `「${texts.join(" / ")}」`;
  if (failure.wrapper) return failure.reason;
  if (!failure.expected.length) return failure.actual.length ? `マッチしないはずが、${quote(failure.actual)}になる` : failure.reason;
  if (failure.reason !== "テキストが違います") return failure.reason;
  return failure.actual.length ? `${quote(failure.expected)}になるはずが、${quote(failure.actual)}になる` : `${quote(failure.expected)}になるはずが、記録にならない`;
}

/** 外れた例の行（コードブロックの中のコマンドの行）。`failure.line` はコードブロックの頭の行。 */
const missOf = (failure: ExampleFailure): FilterMiss => ({ line: failure.line + 1, lines: Math.max(1, failure.command.split("\n").length), text: missText(failure) });

export class FilterDesk {
  private readonly configDir: string;
  private readonly build: (options: BuildOptions) => Promise<BuildResult>;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private state: FilterBuild = { state: "idle", started_at: null, finished_at: null, failures: [], error: null };
  /** 走っている作り直し（テストで待つ）。 */
  running: Promise<void> | null = null;
  private readonly offFile: SwitchFile;

  constructor(options: FilterDeskOptions) {
    this.configDir = options.configDir;
    this.offFile = new SwitchFile(switchPath(this.configDir, "command"), true);
    this.build = options.build ?? buildRules;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.log(`den: ${FILTER_NAMES.user}を作り直す: ${line}`));
  }

  /** 標準フィルターの例の一覧と、OFF にした `:id`。`command.switch` を読めなければ `off_error` にその理由。 */
  async list(): Promise<{ entries: FilterEntryView[]; off: string[]; off_error: string | null }> {
    const entries = bundledList().entries.map((entry) => ({
      id: entry.id,
      extends: entry.extends,
      heading: entry.heading,
      section: entry.section,
      commands: entry.commands.map(({ command, output }) => ({ command, output })),
      negatives: entry.negatives.map(({ reason, commands }) => ({ reason, commands: commands.map(({ command }) => ({ command })) })),
    }));
    const off = await readOffList(this.configDir);
    return { entries, off: off?.ids ?? [], off_error: off?.error ?? null };
  }

  /** 標準フィルター `id` を OFF（`off` が true）・ON にする。`command.switch` のほかの行（コメントなど）は残す。標準フィルターにない `:id` は not_found。 */
  setOff(id: unknown, off: unknown): Promise<{ id: string; off: boolean; off_ids: string[] }> {
    if (typeof id !== "string" || !id.trim()) throw new DenError("invalid", "id は文字列です");
    if (typeof off !== "boolean") throw new DenError("invalid", "off は true か false です");
    const key = id.trim().replace(/^:/, "");
    if (!bundledList().entries.some((entry) => entry.id === key)) throw new DenError("not_found", `:${key} は${FILTER_NAMES.bundled}にありません`);
    // 既定は ON なので、ON に戻すときは行を消す
    return this.offFile.set(key, off ? "off" : null).then((text) => ({ id: key, off, off_ids: parseOffList(text) }));
  }

  /** カスタムフィルターの例の一覧（なければ null）と、`filter.toml` があるか、作り直しの様子。 */
  async custom(): Promise<{ text: string | null; toml: boolean; build: FilterBuild }> {
    const examplesPath = filterPath(this.configDir, "examples");
    let text: string | null;
    let toml: boolean;
    try {
      text = await readText(examplesPath);
      toml = (await readText(filterPath(this.configDir, "rules"))) !== null;
    } catch (error) {
      throw new DenError("conflict", `${FILTER_NAMES.user}を読めません（${errorText(error)}）`);
    }
    // den を起動してから保存していないのに、filter.md が filter.toml より新しい（作り直しの途中で起動し直したなど）なら、作り直していない（stale）
    if (this.state.state === "idle" && text !== null && (await this.stale(examplesPath))) return { text, toml, build: { ...this.state, state: "stale", failures: [] } };
    return { text, toml, build: { ...this.state, failures: [...this.state.failures] } };
  }

  /** filter.md が filter.toml より新しいか（filter.toml がなければ true）。読めなければ false。 */
  private async stale(examplesPath: string): Promise<boolean> {
    try {
      const md = (await stat(examplesPath)).mtimeMs;
      const toml = await stat(filterPath(this.configDir, "rules")).then((info) => info.mtimeMs, () => null);
      return toml === null || md > toml;
    } catch {
      return false;
    }
  }

  /**
   * カスタムフィルターの例の一覧を `text` で書き、裏で `filter.toml` を作り直す（終わりを待たずに返す）。
   * 作り直している間と、`filter.md` がなく `filter.toml` だけあるときは conflict。
   */
  async save(text: unknown): Promise<{ text: string | null; toml: boolean; build: FilterBuild }> {
    if (typeof text !== "string") throw new DenError("invalid", "text は文字列です");
    if (text.length > CUSTOM_FILTER_MAX) throw new DenError("invalid", `text は ${CUSTOM_FILTER_MAX} 字までです`);
    if (this.state.state === "building") throw new DenError("conflict", `${FILTER_NAMES.user}を作り直しています。終わってから保存してください`);
    // 確かめた直後（最初の await の前）に作り直している間にし、ほぼ同時の保存が両方とも確かめを抜けないようにする。書けなければ前の様子に戻す
    const before = this.state;
    this.state = { state: "building", started_at: this.now(), finished_at: null, failures: [], error: null };
    let now: { text: string | null; toml: boolean };
    try {
      now = await this.custom();
      if (now.text === null && now.toml) throw new DenError("conflict", `filter.md がなく filter.toml だけがあるので、書き換えられません`);
      const path = filterPath(this.configDir, "examples");
      await mkdir(this.configDir, { recursive: true });
      await Bun.write(path, text);
    } catch (error) {
      this.state = before;
      throw error;
    }
    // 返すのは作り直しを始めたときの様子（作り直しが先に終わっても、保存した結果としては building を返す）
    const started = { text, toml: now.toml, build: { ...this.state, failures: [] } };
    this.running = this.rebuild(text).catch((error: unknown) => this.finish({ state: "failed", failures: [], error: `作り直せませんでした（${errorText(error)}）` }));
    return started;
  }

  private finish(result: Pick<FilterBuild, "state" | "failures" | "error">): void {
    this.state = { ...this.state, ...result, finished_at: this.now() };
  }

  /** `den filter build --user` と同じに作り、`den filter --check` と同じに確かめる。通れば `filter.toml` と判定の理由を書き、外れがあれば書かない。 */
  private async rebuild(examples: string): Promise<void> {
    const { problems } = parseExamples(examples);
    if (problems.length) {
      this.finish({ state: "failed", failures: problems.map((problem) => ({ line: problem.line, lines: 1, text: problem.message })), error: null });
      return;
    }
    const tomlPath = filterPath(this.configDir, "rules");
    const off = await readOffList(this.configDir);
    const result = await this.build({ examples, current: await readText(tomlPath), user: true, off, rounds: 1, log: this.log });
    if (result.toml === null) {
      this.finish({ state: "failed", failures: [], error: "読めるルールを作れませんでした" });
      return;
    }
    const set = loadRules(BUNDLED_RULES, { source: result.toml, path: tomlPath }, off);
    const report = checkList(FILTER_NAMES.user, examples, set, set.userContext ?? set.context);
    // 標準フィルターの側の問題（command.switch に標準フィルターにない :id があるなど）は、書き換えた例の一覧の外れにしない
    const failures = [
      ...report.problems.map((problem) => ({ line: problem.line, lines: 1, text: problem.message })),
      ...report.failures.map(missOf),
      ...set.problems.filter((problem) => problem.origin === "user").map((problem) => ({ line: null, lines: 0, text: problem.message })),
    ];
    if (failures.length) {
      this.finish({ state: "failed", failures, error: null });
      return;
    }
    await Bun.write(tomlPath, result.toml);
    await Bun.write(filterPath(this.configDir, "judge"), result.judgments.map((judgment) => JSON.stringify(judgment)).join("\n") + (result.judgments.length ? "\n" : ""));
    this.finish({ state: "ok", failures: [], error: null });
  }
}
