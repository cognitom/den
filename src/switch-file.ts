/**
 * オン・オフのファイル（#841）。項目ごとのオン・オフを、設定のディレクトリ（`~/.config/den/`）の直下に同じ形で置く。
 * - `command.switch` は標準フィルターの `:id`（頭の `:` はあってもなくても同じ名前。ほかの 2 つでは外さない）、`memory.switch` は共有のメモリの項目の名前、`log.switch` はログフィルターのツールとスキルの名前。
 * - 1 行に `on <名前>` か `off <名前>`。`#` から後ろと空の行は読まない。同じ名前が 2 行あれば後の行を使う。書いていない名前は既定に従う。
 * - 書き換えは 1 つの名前の行だけを替え、ほかの行とコメントは残す。
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DenError } from "./errors.ts";
import { readOptional, writeAtomic } from "./fs-util.ts";

/** オン・オフのファイルの名前。 */
export const SWITCH_FILES = { command: "command.switch", memory: "memory.switch", log: "log.switch" } as const;

export type Choice = "on" | "off";
/** 名前ごとの選択。鍵はファイルに書く名前。 */
export type Choices = ReadonlyMap<string, Choice>;

/** 設定のディレクトリ `dir` の中のオン・オフのファイルのパス。 */
export function switchPath(dir: string, kind: keyof typeof SWITCH_FILES): string {
  return join(dir, SWITCH_FILES[kind]);
}

/**
 * 1 行の選択。`#` から後ろを外し、`on`・`off` と名前の 2 語のものだけ。ほかは null。
 * `colon` なら名前の頭の `:`（標準フィルターの `:id` の書き方）を外す（`command.switch` だけ）。
 */
function lineChoice(line: string, colon: boolean): { name: string; choice: Choice } | null {
  const words = line.replace(/#.*$/, "").trim().split(/\s+/);
  if (words.length !== 2) return null;
  const [choice, name] = words as [string, string];
  return choice === "on" || choice === "off" ? { name: colon ? name.replace(/^:/, "") : name, choice } : null;
}

/** ファイルの内容を読む。同じ名前が 2 行あれば後の行を使う。形に合わない行は読まない。`colon` は `lineChoice` と同じ。 */
export function parseSwitch(text: string, colon = false): Map<string, Choice> {
  const choices = new Map<string, Choice>();
  for (const line of text.split(/\r?\n/)) {
    const found = lineChoice(line, colon);
    if (found) choices.set(found.name, found.choice);
  }
  return choices;
}

/** `off` の名前（書いた順）。 */
export function offNames(choices: Choices): string[] {
  return [...choices].filter(([, choice]) => choice === "off").map(([name]) => name);
}

/**
 * 内容 `text` の名前 `name` の行を、1 行の `<choice> <name>` にする（`choice` が null なら消す）。ほかの行とコメントは残す。
 * 書き換える行の `#` から後ろ（前の空白ごと）は残す。
 */
export function rewriteSwitch(text: string, name: string, choice: Choice | null, colon = false): string {
  // 改行はファイルの元の形（最初の改行が CRLF なら CRLF）に合わせる
  const eol = /^[^\n]*\r\n/.test(text) ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const kept: string[] = [];
  let placed = false;
  for (const line of lines) {
    if (lineChoice(line, colon)?.name !== name) {
      kept.push(line);
      continue;
    }
    // 最初の行だけを書き換え、ほかの同じ名前の行は消す
    if (choice !== null && !placed) kept.push(`${choice} ${name}${line.match(/\s*#.*$/)?.[0] ?? ""}`);
    placed = true;
  }
  if (choice !== null && !placed) kept.push(`${choice} ${name}`);
  return kept.length ? `${kept.join(eol)}${eol}` : "";
}

/** 1 つのオン・オフのファイルの書き換え。書き換えを重ねない。`colon` なら名前の頭の `:` を外す（`command.switch`）。 */
export class SwitchFile {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly path: string,
    private readonly colon = false,
  ) {}

  /** 名前 `name` を on・off・既定（null。行を消す）にし、書いた後の内容を返す。変わるときだけ書く。読めなければ conflict。 */
  set(name: string, choice: Choice | null): Promise<string> {
    const run = this.queue.then(async () => {
      let text: string;
      try {
        text = (await readOptional(this.path)) ?? "";
      } catch (error) {
        throw new DenError("conflict", `${this.path} を読めません（${(error as { code?: unknown }).code ?? error}）`);
      }
      const next = rewriteSwitch(text, name, choice, this.colon);
      if (next !== text) {
        await mkdir(dirname(this.path), { recursive: true });
        await writeAtomic(this.path, next, 0o600);
      }
      return next;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
