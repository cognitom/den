/**
 * コマンドフィルターの例の一覧（`rules/filter.md`・`~/.config/den/filter.md`）を読み、ルールで確かめる（`den filter --check`）。
 *
 * 例の一覧の形:
 * - `### <記録の文> [<タグ>, …] :<id>` が 1 つの記録。下のコードブロックが、その記録になるコマンド。すぐ下の引用（`>`）は、そのコマンドの結果の文。
 *   1 つのコマンドから記録が 2 つ出るときは、文を ` / ` でつなぐ。
 * - `### …` の下の `#### <記録の文> [<タグ>, …] :<id>` は、すぐ上の `###` のルールのオーバーライド（`extends`）。文とタグは、オーバーライドした後の記録のもの。
 * - `#### ~ <理由>` は、すぐ上の記録と似ているが検出しないコマンド。
 * - `## ラッパー` の下の `### <ラッパー>` は、後ろのコマンドをそのまま走らせるラッパー（`toolbox run` のように 2 語以上でもよい）。
 *   下のコードブロックがそのラッパーを付けたコマンドの例で、すぐ下の引用（`` > `<コマンド>` を見る ``）が、内側として見るコマンド。
 */

import { type RenderedEvent, type RuleContext, ruleEvents, type RuleSet } from "./rules.ts";

/** 例の 1 つのコマンド。`output` は結果の文（なければ null）。`line` は一覧の行番号（1 から）。 */
export type ExampleCommand = { command: string; output: string | null; line: number };

/** 例の一覧の 1 つの記録。`texts` は ` / ` で分けた文。`negatives` は検出しない例。`extends` はオーバーライドする元の id（`####` の見出し。`###` なら null）。 */
export type ExampleEntry = {
  id: string;
  extends: string | null;
  texts: string[];
  tags: string[];
  heading: string;
  section: string;
  line: number;
  commands: ExampleCommand[];
  negatives: Array<{ reason: string; line: number; commands: ExampleCommand[] }>;
};

/** 例の一覧の問題（読めない見出しなど）。`line` は一覧の行番号（1 から）。 */
export type ExampleProblem = { line: number; message: string };

/** ラッパーの例。`inner` は内側として見るコマンド。 */
export type WrapperExample = { command: string; inner: string; line: number };

/** 例の一覧のラッパー（`## ラッパー` の `### <ラッパー>`）。`name` は語を 1 つの空白でつないだもの。 */
export type WrapperEntry = { name: string; line: number; examples: WrapperExample[] };

export type ExampleList = { entries: ExampleEntry[]; wrappers: WrapperEntry[]; problems: ExampleProblem[] };

/** ラッパーを書く種類の見出し（`## ラッパー`）。 */
export const WRAPPER_SECTION = "ラッパー";

/** 内側として見るコマンドの引用（`` `<コマンド>` を見る ``）。 */
const INNER = /^`([^`]+)`\s*を見る\s*$/;

/** コマンドがラッパーの語で始まるか（頭の語はパスで書いてもよい）。 */
function startsWithWrapper(command: string, name: string): boolean {
  const words = command.trim().split(/\s+/);
  const parts = name.split(" ");
  return parts.every((part, at) => (at === 0 ? words[0]!.replace(/^.*\//, "") : words[at]) === part);
}

/** 記録の見出し（`###<文> [<タグ>] :<id>`）。 */
export const HEADING = /^### (.+?) \[([^\]]*)\] :(\S+)\s*$/;

/** オーバーライドの記録の見出し（`#### <文> [<タグ>] :<id>`）。 */
export const EXTENSION_HEADING = /^#### (?!~)(.+?) \[([^\]]*)\] :(\S+)\s*$/;

/** 例の一覧の問題の文（`den filter --check`・`den doctor`・`den filter build` が出す）。 */
export function exampleProblemText(problems: readonly ExampleProblem[]): string {
  return problems.map((problem) => `${problem.line} 行目: ${problem.message}`).join("、");
}

/** 形に合わない見出しの問題の文。 */
const BAD_HEADING = "記録の見出しは ### <記録のテキスト> [<タグ>] :<id> のフォーマットです";
const BAD_EXTENSION = "#### の見出しは #### <記録のテキスト> [<タグ>] :<id>（オーバーライド）か #### ~ <理由>（マッチしない例）のフォーマットです";

/** 例の一覧を読む。 */
export function parseExamples(markdown: string): ExampleList {
  const lines = markdown.split("\n");
  const entries: ExampleEntry[] = [];
  const problems: ExampleProblem[] = [];
  /** ラッパーと、その例（引用は `output` に集め、終わりに内側のコマンドとして読む）。 */
  const wrapped: Array<{ name: string; line: number; commands: ExampleCommand[] }> = [];
  let section = "";
  let entry: ExampleEntry | null = null;
  /** すぐ上の `###` の記録。 */
  let base: ExampleEntry | null = null;
  let target: ExampleCommand[] | null = null;
  let last: ExampleCommand | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      const start = i;
      const body: string[] = [];
      for (i += 1; i < lines.length && !lines[i]!.startsWith("```"); i += 1) body.push(lines[i]!);
      last = null;
      if (target !== null) {
        last = { command: body.join("\n"), output: null, line: start + 1 };
        target.push(last);
      }
      continue;
    }
    if (line.startsWith(">")) {
      if (last !== null) {
        const text = line.replace(/^> ?/, "");
        last.output = last.output === null ? text : `${last.output}\n${text}`;
      }
      continue;
    }
    if (line.trim() === "") continue;
    last = null;
    if (line.startsWith("## ")) {
      section = line.slice(3).trim();
      entry = null;
      base = null;
      target = null;
      continue;
    }
    if (section === WRAPPER_SECTION) {
      // ラッパーの種類の中は、`### <ラッパー>` だけを読む（記録の見出しは書けない）。区切るのは見出しの行だけ（地の文では区切らない）
      if (!line.startsWith("### ")) {
        if (line.startsWith("#")) {
          target = null;
          problems.push({ line: i + 1, message: "「## ラッパー」の中の見出しは ### <ラッパー> だけです" });
        }
        continue;
      }
      target = null;
      const name = line.slice(4).trim().split(/\s+/).filter(Boolean).join(" ");
      if (!name || HEADING.test(line) || name.includes("`")) {
        problems.push({ line: i + 1, message: "「## ラッパー」の中の見出しは ### <ラッパー>（toolbox run など）です" });
        continue;
      }
      const item = { name, line: i + 1, commands: [] as ExampleCommand[] };
      wrapped.push(item);
      target = item.commands;
      continue;
    }
    const heading = HEADING.exec(line);
    const extension = heading ? null : EXTENSION_HEADING.exec(line);
    if (heading || (extension && base !== null)) {
      const found = (heading ?? extension)!;
      entry = {
        id: found[3]!,
        extends: heading ? null : base!.id,
        texts: found[1]!.split(" / ").map((text) => text.trim()),
        tags: found[2]!.split(",").map((tag) => tag.trim()).filter(Boolean),
        heading: found[1]!,
        section,
        line: i + 1,
        commands: [],
        negatives: [],
      };
      if (heading) base = entry;
      entries.push(entry);
      target = entry.commands;
      continue;
    }
    if (extension) problems.push({ line: i + 1, message: "オーバーライドの見出し（####）の上に、元の記録の見出し（###）がありません" });
    const negative = /^#### ~\s*(.*)$/.exec(line);
    if (negative && entry !== null) {
      const item = { reason: negative[1]!.trim(), line: i + 1, commands: [] as ExampleCommand[] };
      entry.negatives.push(item);
      target = item.commands;
      continue;
    }
    // 形に合わない `###`・`####` の見出し（タグや :<id> がない、後が半角の空白でないなど）は読まずに問題にする。
    // 下の書き込みを 1 つ前の記録に付けない（`####` なら、すぐ上の `###` の記録は残す）
    if (!negative && !extension && /^#{3,4}(?!#)/.test(line)) {
      const sub = line.startsWith("####");
      problems.push({ line: i + 1, message: sub ? BAD_EXTENSION : BAD_HEADING });
      entry = null;
      target = null;
      if (!sub) base = null;
      continue;
    }
    if (line.startsWith("#")) target = null;
  }
  const wrappers: WrapperEntry[] = [];
  const names = new Set<string>();
  for (const item of wrapped) {
    if (names.has(item.name)) problems.push({ line: item.line, message: `ラッパー ${item.name} が重なっています` });
    names.add(item.name);
    if (!item.commands.length) problems.push({ line: item.line, message: `ラッパー ${item.name} の下に、例のコマンドがありません` });
    const examples: WrapperExample[] = [];
    for (const example of item.commands) {
      // 引用が 2 行以上でも、1 行目の「`<コマンド>` を見る」を読む
      const inner = INNER.exec((example.output ?? "").split("\n")[0]!);
      if (!startsWithWrapper(example.command, item.name)) problems.push({ line: example.line, message: `ラッパーの例が ${item.name} で始まっていません` });
      else if (!inner) problems.push({ line: example.line, message: "ラッパーの例のすぐ下に、内側として見るコマンドを「> `<コマンド>` を見る」と書いてください" });
      else examples.push({ command: example.command, inner: inner[1]!.trim(), line: example.line });
    }
    wrappers.push({ name: item.name, line: item.line, examples });
  }
  return { entries, wrappers, problems };
}

/**
 * 例の外れ。`expected` は見出しの文（検出しない例なら空）、`actual` は出た文（検出しない例なら、その id のルールが出した文）。
 * `extra` は、見出しにない文を出したほかのルールの id。
 */
export type ExampleFailure = { id: string; line: number; command: string; output: string | null; expected: string[]; actual: string[]; reason: string; extra?: string[]; wrapper?: true };

/** 見出しにない文を出した、ほかのルールの id（同じ文が 2 つ出れば、2 つ目は見出しにない）。 */
function extraRules(events: readonly RenderedEvent[], expected: readonly string[], id: string): string[] {
  const left = [...expected];
  const found = new Set<string>();
  for (const event of events) {
    const at = left.indexOf(event.text);
    if (at >= 0) left.splice(at, 1);
    else if (event.rule !== null && event.rule !== id) found.add(event.rule);
  }
  return [...found];
}

/**
 * 例の一覧のすべての例を、読む仕組みで確かめる。
 * 検出する例は、すべてのルールが出す文が見出しの文と同じ並びで、その中にその id のルールの記録があり、その記録のタグが見出しのタグと同じこと。
 * オーバーライドの例（`####`）は、その id のルールの `extends` に元の id があること。検出しない例は、その id のルールが何も出さないこと。
 */
export function checkExamples(list: ExampleList, set: RuleSet, context: RuleContext = set.context): { failures: ExampleFailure[]; count: number } {
  const failures: ExampleFailure[] = [];
  let count = 0;
  for (const entry of list.entries) {
    const rule = set.byId.get(entry.id);
    for (const example of entry.commands) {
      count += 1;
      const base = { id: entry.id, line: example.line, command: example.command, output: example.output, expected: entry.texts };
      if (!rule) {
        failures.push({ ...base, actual: [], reason: `:${entry.id} のフィルターのルールがありません` });
        continue;
      }
      const events = ruleEvents(example.command, example.output ?? "", set, context);
      const actual = events.map((event) => event.text);
      if (entry.extends !== null && !rule.extends.includes(entry.extends)) {
        failures.push({ ...base, actual, reason: `:${entry.id} は :${entry.extends} のオーバーライド（extends）ではありません` });
        continue;
      }
      if (JSON.stringify(actual) !== JSON.stringify(entry.texts)) {
        const extra = extraRules(events, entry.texts, entry.id);
        failures.push({ ...base, actual, reason: "テキストが違います", ...(extra.length ? { extra } : {}) });
        continue;
      }
      const mine = own(events, entry.id);
      if (!mine.length) {
        failures.push({ ...base, actual, reason: `:${entry.id} のフィルターのルールの記録が出ません（${[...new Set(events.map((event) => `:${event.rule}`))].join("、")}）` });
        continue;
      }
      const wanted = [...new Set(entry.tags)].sort().join(",");
      const wrong = mine.find((event) => [...new Set(event.tags)].sort().join(",") !== wanted);
      if (wrong) failures.push({ ...base, actual, reason: `タグが違います（${wrong.tags.join(", ")}）` });
    }
    for (const negative of entry.negatives) {
      for (const example of negative.commands) {
        count += 1;
        if (!rule) continue;
        const actual = own(ruleEvents(example.command, example.output ?? "", set, context), entry.id).map((event) => event.text);
        if (actual.length) failures.push({ id: entry.id, line: example.line, command: example.command, output: example.output, expected: [], actual, reason: `マッチしない例（${negative.reason}）で出ました` });
      }
    }
  }
  for (const wrapper of list.wrappers) {
    for (const example of wrapper.examples) {
      count += 1;
      const events = ruleEvents(example.command, "", set, context);
      const inner = ruleEvents(example.inner, "", set, context);
      const base = { id: wrapper.name, line: example.line, command: example.command, output: null, expected: inner.map((event) => event.text), actual: events.map((event) => event.text), wrapper: true as const };
      if (!set.wrappers.includes(wrapper.name)) failures.push({ ...base, reason: `ラッパー ${wrapper.name} がフィルターのルールのファイルにありません` });
      else if (!contains(events, inner)) failures.push({ ...base, reason: `内側の ${example.inner} の記録が出ません` });
    }
  }
  return { failures, count };
}

/** `inner` の記録（ルールと文）が、並びを保って `events` の中にあるか（ラッパーそのものに当たるルールの記録は、間にあってよい）。 */
function contains(events: readonly RenderedEvent[], inner: readonly RenderedEvent[]): boolean {
  let at = 0;
  for (const event of events) if (at < inner.length && event.rule === inner[at]!.rule && event.text === inner[at]!.text) at += 1;
  return at === inner.length;
}

function own(events: readonly RenderedEvent[], id: string): RenderedEvent[] {
  return events.filter((event) => event.rule === id);
}
