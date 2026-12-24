/**
 * コマンドフィルター（付いてくる `rules/filter.toml` と、利用者の `~/.config/den/filter.toml`）を読み、人格の Bash のコマンドと結果から記録を検出する。
 * ルールは記録の表示にだけ使う。マージ権の判定と issue・PR の問い合わせ直しは `github.ts` のまま。
 *
 * 検出の仕方は 2 つに分ける。ツールを呼んだとき（`prepareRules`）にコマンドだけで決まる条件と値を読み、結果が届いたとき（`finishRules`）に結果の文で決まるものを読む。
 * 間に持つもの（`Prepared`）は、ルールの id と取り出した値だけで、コマンドの全文は持たない。記録の文は den の側で差し込む（`renderMatch`）。
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import bundledSource from "../../rules/filter.toml" with { type: "text" };
import { filterPath } from "./filter-files.ts";
import { basename, ENV_ASSIGNMENT, plainText, readCommands, type SimpleCommand } from "../transcript/github.ts";
import { repoAt } from "../config/repos.ts";
import { offNames, parseSwitch, switchPath } from "./switch-file.ts";
import { CHECKS, isOutputCheck, OutputState, strings, VIA, type CheckInput, type Json } from "./rule-checks.ts";

/** ルールに付けられるタグ。 */
export const RULE_TAGS: readonly string[] = ["github", "shell", "docker", "claude", "web", "danger", "alert", "important"];

/** ルールの出どころ。`bundled` は den に付いてくるもの、`user` は利用者のもの。 */
export type RuleOrigin = "bundled" | "user";

/** 例の中の人格のリポジトリと den のリポジトリの一覧（`[context]`）。den の中では、人格のリポジトリと repos.json の一覧を渡す。 */
export type RuleContext = { own: string; repos: ReadonlyArray<{ name: string; full: string; path: string }> };

type Value = string | string[];

/** 値の出どころ（`[rule.take]` の 1 つ）。 */
type Source = Record<string, unknown>;

/** 合う条件（`[[rule.when]]` の 1 つ）。 */
type When = Record<string, unknown>;

export type Rule = {
  id: string;
  origin: RuleOrigin;
  kind: "github" | "command";
  fire: "ok" | "done";
  unwrap: string;
  text: string[];
  url: string[];
  tags: string[];
  require: string[];
  each: string | null;
  extends: string[];
  suffix: string;
  when: When[];
  take: Record<string, Source[]>;
};

/** 読んだ文法。別名は両向きを同じに見る（`canon` が同じ名前の代表を返す）。 */
type Grammar = {
  canon: (option: string) => string;
  values: ReadonlySet<string>;
  booleans: ReadonlySet<string> | null;
  optional: ReadonlySet<string>;
  bundles: boolean;
  stop: boolean;
  positional: number;
};

/** 剥がし方。`added` は、上の階の `wrappers` から `prefixes` に足したラッパー（`[unwrap.*]` に書いていないもの）。 */
export type Unwrap = { prefixes: ReadonlySet<string>; elevators: ReadonlySet<string>; shells: ReadonlySet<string>; reread: ReadonlySet<string>; added: ReadonlySet<string> };

/**
 * ルールのファイルを読んだときの問題。`den doctor` が要対応にする。
 * `kind` は直し方の違う問題のフラグ。`off-file` は `command.switch` を読めない、`off-extends` はカスタムフィルターが OFF にした標準フィルターを書き換える（`parent` がその :id）。
 */
export type RuleProblem = { origin: RuleOrigin; message: string; kind?: "off-file" } | { origin: RuleOrigin; message: string; kind: "off-extends"; id: string; parent: string };

export type RuleSet = {
  /** 付いてくるルール、利用者のルールの順。重なった id の後のものは入れない。 */
  rules: Rule[];
  byId: ReadonlyMap<string, Rule>;
  grammars: ReadonlyMap<string, Grammar>;
  unwraps: ReadonlyMap<string, Unwrap>;
  /** ラッパー（付いてくる分と利用者の分の `wrappers`）。すべての剥がし方の `prefixes` に入っている。 */
  wrappers: readonly string[];
  /** 例を確かめるときの人格のリポジトリと den のリポジトリの一覧。`context` は付いてくるファイルのもの、`userContext` は利用者のファイルのもの（なければ null）。 */
  context: RuleContext;
  userContext: RuleContext | null;
  problems: RuleProblem[];
  /** 利用者のファイルを読めたか（ないときも true）。 */
  userLoaded: boolean;
  userPath: string | null;
  /** OFF にした標準フィルターの `:id`（`command.switch` で off にあり、標準フィルターにあるもの。`rules` には入れない）。 */
  off: ReadonlySet<string>;
  /** `command.switch` で off にあるのに標準フィルターにない `:id`（書いた順）。`den doctor` が要対応にする。 */
  unknownOff: string[];
  /** `command.switch` のパス（読まなければ null）。 */
  offPath: string | null;
};

// 読み込み

/** 利用者のルールのディレクトリ。 */
export function userRulesDir(): string {
  return process.env.DEN_CONFIG_DIR ?? join(homedir(), ".config/den");
}

/** 付いてくるルールのファイルの内容。 */
export const BUNDLED_RULES: string = bundledSource as unknown as string;

/** 利用者のルールのファイル。`error` はファイルを読めなかった理由（権限がないなど）。 */
export type UserRules = { source: string; path: string; error?: undefined } | { source?: undefined; path: string; error: string };

/** OFF にした標準フィルターの `:id` の一覧（`command.switch`）。`error` はファイルを読めなかった理由。 */
export type OffList = { ids: string[]; path: string; error?: undefined } | { ids?: undefined; path: string; error: string };

/** `command.switch` の内容から、OFF にした `:id` を読む（頭の `:` は外す）。 */
export function parseOffList(source: string): string[] {
  return offNames(parseSwitch(source, true));
}

/**
 * 付いてくるルールと、利用者のルール（`user` が null なら読まない）を読む。利用者の分が読めなければ、利用者の分だけ飛ばす。
 * `off` の `:id` の標準フィルターは入れない（`off` が null か読めなければ、すべて入れる）。
 */
export function loadRules(bundled: string, user: UserRules | null, off: OffList | null = null): RuleSet {
  const problems: RuleProblem[] = [];
  const base = parseFile(bundled, "bundled", problems);
  if (base === null) throw new Error("標準フィルター（rules/filter.toml）を読めません");
  if (off?.error !== undefined) problems.push({ origin: "bundled", message: `${off.path} を読めません（${off.error}）`, kind: "off-file" });
  const offIds = new Set(off?.ids ?? []);
  const bundledIds = new Set(base.rule.map((raw) => (typeof raw.id === "string" ? raw.id.replace(/^:/, "") : "")));
  const unknownOff = (off?.ids ?? []).filter((id) => !bundledIds.has(id));
  const offApplied = new Set([...offIds].filter((id) => bundledIds.has(id)));
  let extra: ParsedFile | null = null;
  let userLoaded = true;
  if (user?.error !== undefined) {
    problems.push({ origin: "user", message: `${user.path} を読めません（${user.error}）` });
    userLoaded = false;
  } else if (user !== null) {
    extra = parseFile(user.source!, "user", problems);
    if (extra === null) userLoaded = false;
  }
  const grammarSpecs = new Map<string, Record<string, unknown>>(Object.entries(base.grammar));
  const unwrapSpecs = new Map<string, Record<string, unknown>>(Object.entries(base.unwrap));
  // 文法と剥がし方は、付いてくる分にない名前だけを利用者の分から足す
  for (const [key, spec] of Object.entries(extra?.grammar ?? {})) if (!grammarSpecs.has(key)) grammarSpecs.set(key, spec);
  for (const [key, spec] of Object.entries(extra?.unwrap ?? {})) if (!unwrapSpecs.has(key)) unwrapSpecs.set(key, spec);
  const grammars = new Map<string, Grammar>();
  for (const key of grammarSpecs.keys()) {
    const grammar = compileGrammar(key, grammarSpecs, new Set());
    if (grammar) grammars.set(key, grammar);
  }
  // ラッパー（上の階の `wrappers`）は、付いてくる分と利用者の分を合わせ、すべての剥がし方の `prefixes` に足す
  const wrappers = [...new Set([...base.wrappers, ...(extra?.wrappers ?? [])])];
  const unwraps = new Map<string, Unwrap>();
  for (const [key, spec] of unwrapSpecs) unwraps.set(key, compileUnwrap(spec, wrappers));

  const rules: Rule[] = [];
  const byId = new Map<string, Rule>();
  for (const [file, origin] of [[base, "bundled"], [extra, "user"]] as const) {
    for (const raw of file?.rule ?? []) {
      // OFF にした標準フィルターは入れない（カスタムフィルターの同じ :id は入る）
      if (origin === "bundled" && typeof raw.id === "string" && offApplied.has(raw.id.replace(/^:/, ""))) continue;
      const rule = compileRule(raw, origin, problems, unwraps, grammars);
      if (rule === null) continue;
      // OFF にした標準フィルターを書き換える標準フィルターは、その元から外す（同じ :id のカスタムフィルターにくっつかないように）。元がすべて OFF なら入れない
      if (origin === "bundled" && rule.extends.some((parent) => offApplied.has(parent))) {
        rule.extends = rule.extends.filter((parent) => !offApplied.has(parent));
        if (!rule.extends.length) continue;
      }
      if (byId.has(rule.id)) {
        problems.push({ origin, message: `:${rule.id} が重なっています` });
        continue;
      }
      byId.set(rule.id, rule);
      rules.push(rule);
    }
  }
  for (const rule of rules) {
    for (const parent of rule.extends) {
      if (byId.has(parent)) continue;
      // カスタムフィルターが OFF にした標準フィルターを書き換えても出ない（標準フィルターの分は、読むときに外してある）
      if (offApplied.has(parent)) {
        problems.push({ origin: "user", message: `:${rule.id} の extends の :${parent} は OFF にした標準フィルターです`, kind: "off-extends", id: rule.id, parent });
        continue;
      }
      problems.push({ origin: rule.origin, message: `:${rule.id} の extends の :${parent} がありません` });
    }
  }
  return {
    rules,
    byId,
    grammars,
    unwraps,
    wrappers,
    context: base.context ?? { own: "", repos: [] },
    userContext: extra?.context ?? null,
    problems,
    userLoaded,
    userPath: user?.path ?? null,
    off: offApplied,
    unknownOff,
    offPath: off?.path ?? null,
  };
}

/**
 * ルールのファイルを読んだもの。`source` は上の階の `source`（例の一覧の頭のハッシュ。`den filter build` が書く）。
 * `wrappers` は上の階の `wrappers`（例の一覧の「## ラッパー」から `den filter build` が書くラッパー。`toolbox run` のように 2 語以上でもよい）。
 */
export type ParsedFile = {
  context: RuleContext | null;
  source: string | null;
  wrappers: string[];
  unwrap: Record<string, Record<string, unknown>>;
  grammar: Record<string, Record<string, unknown>>;
  rule: Record<string, unknown>[];
};

/** ルールのファイルを読む（問題は捨てる）。TOML として読めなければ null。 */
export function readRuleFile(source: string): ParsedFile | null {
  return parseFile(source, "bundled", []);
}

function parseFile(source: string, origin: RuleOrigin, problems: RuleProblem[]): ParsedFile | null {
  let data: Record<string, unknown>;
  try {
    data = Bun.TOML.parse(source) as Record<string, unknown>;
  } catch (error) {
    problems.push({ origin, message: `TOML として読めません（${error instanceof Error ? error.message : String(error)}）` });
    return null;
  }
  const object = (value: unknown): Record<string, Record<string, unknown>> =>
    isRecord(value) ? (Object.fromEntries(Object.entries(value).filter(([, spec]) => isRecord(spec))) as Record<string, Record<string, unknown>>) : {};
  // 知らない鍵（表より後ろに書いた上の階の鍵が、表の中の鍵になったものなど）
  const unknown = (keys: string[], known: ReadonlySet<string>, where: string) => {
    for (const key of keys) if (!known.has(key)) problems.push({ origin, message: `知らないキー ${where}${key}` });
  };
  unknown(Object.keys(data), TOP_KEYS, "");
  if (isRecord(data.context)) unknown(Object.keys(data.context), CONTEXT_KEYS, "context.");
  // 形の違う鍵（`[[rule]]` を `[rule]` と書いたものなど）
  const shape = (ok: boolean, message: string) => {
    if (!ok) problems.push({ origin, message });
  };
  shape(data.rule === undefined || (Array.isArray(data.rule) && data.rule.every(isRecord)), "rule のスキーマが違います（[[rule]] で書く）");
  for (const key of ["grammar", "unwrap"] as const) {
    const value = data[key];
    shape(value === undefined || (isRecord(value) && Object.values(value).every(isRecord)), `${key} のスキーマが違います（[${key}.<名前>] で書く）`);
  }
  shape(data.context === undefined || isRecord(data.context), "context のスキーマが違います（[context] で書く）");
  shape(data.version === undefined || typeof data.version === "number", "version のスキーマが違います（数で書く）");
  shape(data.wrappers === undefined || (Array.isArray(data.wrappers) && data.wrappers.every((name) => typeof name === "string" && wrapperName(name) !== null)), "wrappers のスキーマが違います（ラッパーの名前の文字列の配列で書く）");
  const context = isRecord(data.context) ? contextOf(data.context) : null;
  return {
    context,
    source: typeof data.source === "string" ? data.source : null,
    wrappers: Array.isArray(data.wrappers) ? data.wrappers.flatMap((name) => (typeof name === "string" ? (wrapperName(name) ?? []) : [])) : [],
    unwrap: object(data.unwrap),
    grammar: object(data.grammar),
    rule: Array.isArray(data.rule) ? data.rule.filter(isRecord) : [],
  };
}

function contextOf(data: Record<string, unknown>): RuleContext {
  const repos = Array.isArray(data.repos) ? data.repos.filter(isRecord) : [];
  return {
    own: typeof data.own === "string" ? data.own : "",
    repos: repos.map((repo) => ({ name: String(repo.name ?? ""), full: String(repo.full ?? ""), path: String(repo.path ?? "") })),
  };
}

/** ルールのファイルの上の階の鍵と、`[context]` の鍵。 */
const TOP_KEYS: ReadonlySet<string> = new Set(["version", "source", "wrappers", "context", "unwrap", "grammar", "rule"]);

/** ラッパーの名前を、語を 1 つの空白でつないだ形にする（`toolbox  run` → `toolbox run`）。語がなければ null。 */
export function wrapperName(text: string): string | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length ? words.join(" ") : null;
}
const CONTEXT_KEYS: ReadonlySet<string> = new Set(["own", "repos"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compileGrammar(key: string, specs: ReadonlyMap<string, Record<string, unknown>>, seen: Set<string>): Grammar | null {
  const spec = specs.get(key);
  if (!spec || seen.has(key)) return null;
  seen.add(key);
  if (typeof spec.same === "string") return compileGrammar(spec.same, specs, seen);
  // 別名をまとめ、まとまりごとに 1 つの代表（並べ替えて最初の名前）を決める
  const parent = new Map<string, string>();
  const find = (name: string): string => {
    let at = name;
    while (parent.has(at) && parent.get(at) !== at) at = parent.get(at)!;
    return at;
  };
  const union = (a: string, b: string) => {
    const [x, y] = [find(a), find(b)].sort();
    if (x !== y) parent.set(y!, x!);
    if (!parent.has(x!)) parent.set(x!, x!);
  };
  if (isRecord(spec.alias)) for (const [a, b] of Object.entries(spec.alias)) if (typeof b === "string") union(a, b);
  const canon = (option: string) => find(option);
  const set = (value: unknown) => new Set(strings(value).map(canon));
  return {
    canon,
    values: set(spec.values),
    booleans: spec.booleans === undefined ? null : set(spec.booleans),
    optional: set(spec.optional_values),
    bundles: spec.bundles === true,
    stop: spec.stop === true,
    positional: typeof spec.positional === "number" ? spec.positional : 0,
  };
}

/** 剥がし方の語の項目。 */
export const UNWRAP_KEYS = ["prefixes", "elevators", "shells", "reread"] as const satisfies ReadonlyArray<Exclude<keyof Unwrap, "added">>;

/** 剥がし方を作る。`wrappers` は `prefixes` に足すラッパー。`[unwrap.*]` になかったものを `added` に覚える。 */
function compileUnwrap(spec: Record<string, unknown>, wrappers: readonly string[] = []): Unwrap {
  const unwrap = Object.fromEntries(UNWRAP_KEYS.map((key) => [key, new Set(strings(spec[key]))])) as Record<(typeof UNWRAP_KEYS)[number], Set<string>>;
  const added = new Set<string>();
  for (const name of wrappers) {
    if (unwrap.prefixes.has(name)) continue;
    unwrap.prefixes.add(name);
    added.add(name);
  }
  return { ...unwrap, added };
}

/**
 * `words[at]` から始まるラッパー（`prefixes` の語）の語の数と名前。2 語以上のラッパー（`toolbox run`）は語がすべて続くときだけで、長いものを先に見る。なければ null。
 * 頭の語はパスで書いてもよい（最後の名前で見る）。続く語は書いたとおりに見る。
 */
function wrapperAt(words: readonly string[], at: number, name: string, prefixes: ReadonlySet<string>): { span: number; key: string } | null {
  let found: { span: number; key: string } | null = prefixes.has(name) ? { span: 1, key: name } : null;
  for (const key of prefixes) {
    if (!key.includes(" ")) continue;
    const parts = key.split(" ");
    if (parts[0] !== name || parts.length <= (found?.span ?? 0)) continue;
    if (parts.slice(1).every((part, k) => words[at + 1 + k] === part)) found = { span: parts.length, key };
  }
  return found;
}

/**
 * 剥がし方の `[unwrap.*]` に書いた語（`prefixes`・`elevators`・`shells`・`reread` のすべて）。
 * 上の階の `wrappers` から足したラッパーは入れない（剥がし方のハッシュと作り直しに、ラッパーを足す・消すことを関わらせない）。
 */
export function unwrapWords(unwrap: Unwrap): Set<string> {
  return new Set(UNWRAP_KEYS.flatMap((key) => [...unwrap[key]].filter((word) => key !== "prefixes" || !unwrap.added.has(word))));
}

/** `[[rule.when]]` の中の、決まった項目。ほかの項目はコードの判定に渡す引数。 */
const WHEN_KEYS: ReadonlySet<string> = new Set(["command", "sub", "has", "lacks", "option", "no_option", "arg", "no_arg", "env", "check", "item"]);

/** `[[rule]]` の鍵。 */
const RULE_KEYS: ReadonlySet<string> = new Set(["id", "source", "kind", "fire", "unwrap", "text", "url", "tags", "require", "each", "extends", "suffix", "when", "take", "examples"]);

function compileRule(
  raw: Record<string, unknown>,
  origin: RuleOrigin,
  problems: RuleProblem[],
  unwraps: ReadonlyMap<string, Unwrap>,
  grammars: ReadonlyMap<string, Grammar>,
): Rule | null {
  const id = typeof raw.id === "string" ? raw.id.replace(/^:/, "") : "";
  if (!id) {
    problems.push({ origin, message: "id のないフィルターのルールがあります" });
    return null;
  }
  const fail = (message: string) => {
    problems.push({ origin, message: `:${id}: ${message}` });
    return null;
  };
  for (const key of Object.keys(raw)) if (!RULE_KEYS.has(key)) problems.push({ origin, message: `:${id}: 知らないキー ${key}` });
  const when = Array.isArray(raw.when) ? raw.when.filter(isRecord) : [];
  if (!when.length) return fail("マッチする条件（[[rule.when]]）がありません");
  const tags = strings(raw.tags);
  for (const tag of tags) if (!RULE_TAGS.includes(tag)) problems.push({ origin, message: `:${id}: 知らないタグ ${tag}` });
  const take: Record<string, Source[]> = {};
  if (isRecord(raw.take)) {
    for (const [name, sources] of Object.entries(raw.take)) take[name] = (Array.isArray(sources) ? sources : [sources]).filter(isRecord);
  }
  // 知らないコードの判定の名前
  const names = [
    ...when.flatMap((item) => (typeof item.check === "string" ? [item.check] : [])),
    ...Object.values(take).flatMap((sources) => sources.flatMap((source) => [source.check, source.output].filter((name): name is string => typeof name === "string"))),
    ...(typeof raw.each === "string" ? [raw.each] : []),
  ];
  for (const name of names) if (!(name in CHECKS)) return fail(`知らないコードの判定 ${name}`);
  // コードの判定が読む文法がなければ、判定が段を読めない
  for (const name of new Set(names)) {
    for (const key of CHECKS[name]!.grammars ?? []) if (!grammars.has(key)) problems.push({ origin, message: `:${id}: コードの判定 ${name} が読む文法 [grammar."${key}"] がありません` });
  }
  for (const [name, sources] of Object.entries(take)) {
    for (const source of sources) {
      if (typeof source.via === "string" && !(source.via in VIA)) return fail(`知らないコードの判定 ${source.via}`);
      // 言い換え（`map`）の値は文字列だけ
      if (source.map !== undefined) {
        const bad = isRecord(source.map) ? Object.entries(source.map).filter(([, value]) => typeof value !== "string").map(([key]) => key) : ["（テーブルでない）"];
        if (bad.length) return fail(`${name} の map の値が文字列ではありません（${bad.join("、")}）`);
      }
    }
  }
  const unwrap = typeof raw.unwrap === "string" ? raw.unwrap : "elevated";
  if (!unwraps.has(unwrap)) return fail(`知らないアンラップ ${unwrap}`);
  // コードの判定が使う剥がし方の項目（`shells` など）が空なら、判定がいつも合わない
  for (const name of new Set(names)) {
    for (const key of CHECKS[name]!.unwrap ?? []) if (unwraps.get(unwrap)![key].size === 0) problems.push({ origin, message: `:${id}: コードの判定 ${name} が使うアンラップの ${key} が、[unwrap.${unwrap}] にありません` });
  }
  const kind =raw.kind === "github" ? "github" : "command";
  return {
    id,
    origin,
    kind,
    fire: raw.fire === "ok" ? "ok" : raw.fire === "done" ? "done" : kind === "github" ? "ok" : "done",
    unwrap,
    text: strings(raw.text),
    url: strings(raw.url),
    tags,
    require: strings(raw.require),
    each: typeof raw.each === "string" ? raw.each : null,
    extends: strings(raw.extends).map((parent) => parent.replace(/^:/, "")),
    suffix: typeof raw.suffix === "string" ? raw.suffix : "",
    when,
    take,
  };
}

/** 例外の頭（コードがあれば `EACCES` などのコード）。 */
export function errorText(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
  return code || (error instanceof Error ? error.message : String(error)).split("\n")[0]!;
}

/** カスタムフィルターのルールのファイル（`filter.toml`）を、更新時刻が変わったときだけ読み直して持つ。 */
let current: { stamp: string; set: RuleSet } | null = null;

/** 今のルール（付いてくる分と利用者の分）。利用者のファイルの更新時刻を見て、変わっていれば読み直す。 */
export function currentRules(): RuleSet {
  const dir = userRulesDir();
  const path = filterPath(dir, "rules");
  const offFile = switchPath(dir, "command");
  const stampOf = (file: string) => {
    try {
      const info = statSync(file);
      return `${info.mtimeMs}:${info.size}`;
    } catch {
      return "none";
    }
  };
  // ないときは付いてくる分だけ（OFF の一覧がなければ、標準フィルターはすべて ON）
  const stamp = stampOf(path);
  const offStamp = stampOf(offFile);
  const key = `${path}\t${stamp}\t${offFile}\t${offStamp}`;
  if (current?.stamp === key) return current.set;
  let user: UserRules | null = null;
  if (stamp !== "none") {
    try {
      user = { source: readFileSync(path, "utf8"), path };
    } catch (error) {
      user = { path, error: errorText(error) };
    }
  }
  let off: OffList | null = null;
  if (offStamp !== "none") {
    try {
      off = { ids: parseOffList(readFileSync(offFile, "utf8")), path: offFile };
    } catch (error) {
      off = { path: offFile, error: errorText(error) };
    }
  }
  const set = loadRules(BUNDLED_RULES, user, off);
  current = { stamp: key, set };
  return set;
}

// 段（ラッパーを剥がした単純なコマンド）

/**
 * ラッパーを剥がした段。`args` は名前の後ろの語（要るときに切り出す。ラッパーが長く続いても段ごとに写さない）、`env` は段の前の代入。
 * `index` は単純なコマンドの並びの中の位置、`first` は単純なコマンドの最初の段か、`key` は並べる順。
 */
class Stage {
  private cut: readonly string[] | null = null;
  private read: ParsedStage | null = null;
  /** 剥がしたラッパーの名前（`toolbox run` のように 2 語以上のものも）。ラッパーでなければ null。 */
  wrapper: string | null = null;

  constructor(
    readonly name: string,
    private readonly words: readonly string[],
    readonly from: number,
    readonly env: Readonly<Record<string, string>>,
    readonly simple: SimpleCommand,
    readonly commands: readonly SimpleCommand[],
    readonly index: number,
    readonly first: boolean,
    readonly key: number[],
  ) {}

  get args(): readonly string[] {
    return (this.cut ??= this.words.slice(this.from));
  }

  /** 文法で読んだもの。段ごとに 1 回だけ読む。 */
  parsed(set: RuleSet): ParsedStage {
    return (this.read ??= parseStage(this, set));
  }
}

/** 読み直しの深さの上限（`bash -c "bash -c …"` が続いても止まるように）。 */
const MAX_DEPTH = 8;

/** 段を並べる間に見つけたこと。`unclear` は、読み直した中の文字列（`bash -c` など）が読み切れず、その字に権限を越えるコマンドがありそうだったか。 */
type Seen = { unclear: boolean };

/** コマンドの段を、剥がし方ごとに並べる。 */
function stagesOf(command: string, unwrap: Unwrap, set: RuleSet, depth = 0, parent: number[] = [], seen: Seen = { unclear: false }): Stage[] {
  if (depth > MAX_DEPTH) return [];
  const { commands, readable } = readCommands(command, "", depth === 0);
  if (depth > 0 && !readable && unclearElevation(plainText(command, false))) seen.unclear = true;
  return commands.flatMap((simple, index) => simpleStages(simple, commands, index, unwrap, set, depth, [...parent, index], seen));
}

function simpleStages(simple: SimpleCommand, commands: readonly SimpleCommand[], index: number, unwrap: Unwrap, set: RuleSet, depth: number, key: number[], seen: Seen): Stage[] {
  const { words, assigned } = simple;
  const stages: Stage[] = [];
  const env: Record<string, string> = {};
  const assign = (word: string) => {
    const eq = word.indexOf("=");
    env[word.slice(0, eq).replace(/\+$/, "")] = word.slice(eq + 1);
  };
  const strings = unwrap.shells.size > 0 || unwrap.reread.size > 0;
  const nested = (text: string) => stagesOf(text, unwrap, set, depth + 1, [...key, stages.length], seen);
  let at = 0;
  let envMode = false;
  while (at < words.length) {
    const word = words[at]!;
    if (at < assigned || (envMode && ENV_ASSIGNMENT.test(word))) {
      assign(word);
      at += 1;
      continue;
    }
    envMode = false;
    const name = basename(word);
    stages.push(new Stage(name, words, at + 1, { ...env }, simple, commands, index, stages.length === 0, [...key, stages.length]));
    const wrapper = wrapperAt(words, at, name, unwrap.prefixes);
    // 2 語以上のラッパーのオプションは、その名前の文法（`[grammar."toolbox run"]`）で読む。なければ頭の語の文法
    const grammar = (wrapper === null ? undefined : set.grammars.get(wrapper.key)) ?? set.grammars.get(name);
    if (wrapper !== null) {
      stages.at(-1)!.wrapper = wrapper.key;
      let i = at + wrapper.span;
      while (i < words.length && words[i]!.startsWith("-") && words[i] !== "-") {
        const option = words[i]!;
        if (option === "--") {
          i += 1;
          break;
        }
        // `command -v`・`ionice -p` は、後ろのコマンドを実行しない
        if (name === "command" && /^-[a-zA-Z]*[vV]/.test(option)) return stages;
        if (name === "ionice" && /^-[a-zA-Z]*[pPu]/.test(option)) return stages;
        const [key, attached] = splitOption(option, grammar);
        if (name === "env" && (grammar?.canon(key) ?? key) === (grammar?.canon("--split-string") ?? "--split-string")) {
          if (!strings) return stages;
          const split = attached ?? words[i + 1] ?? "";
          return [...stages, ...nested([split, ...words.slice(i + (attached === null ? 2 : 1))].join(" "))];
        }
        i += attached === null && takesValue(grammar, key, words[i + 1]) ? 2 : 1;
      }
      if (name === "env" && words[i] === "-") i += 1;
      if (name === "env") envMode = true;
      at = i + (grammar?.positional ?? 0);
      continue;
    }
    if (unwrap.elevators.has(name)) {
      at = skipOptions(words, at + 1, grammar);
      while (at < words.length && ENV_ASSIGNMENT.test(words[at]!)) assign(words[(at += 1) - 1]!);
      continue;
    }
    if (unwrap.shells.has(name)) {
      const text = shellString(words, at + 1, grammar);
      return text === null ? stages : [...stages, ...nested(text)];
    }
    if (unwrap.reread.has(name)) return [...stages, ...nested(words.slice(skipOptions(words, at + 1, grammar)).join(" "))];
    break;
  }
  return stages;
}

/** オプションの名前と、くっつけた値（`--name=value`、値を取る短いオプションの `-xvalue`）。 */
function splitOption(option: string, grammar: Grammar | undefined): [string, string | null] {
  if (option.startsWith("--")) {
    const eq = option.indexOf("=");
    return eq < 0 ? [option, null] : [option.slice(0, eq), option.slice(eq + 1)];
  }
  if (option.length > 2 && takesValue(grammar, option.slice(0, 2), undefined) === true) return [option.slice(0, 2), option.slice(2).replace(/^=/, "")];
  return [option, null];
}

/** オプションが値を取るか。`optional_values` は、次の語が `-` で始まらなければ値を取る。 */
function takesValue(grammar: Grammar | undefined, option: string, next: string | undefined): boolean {
  if (!grammar) return false;
  const name = grammar.canon(option);
  if (grammar.optional.has(name)) return next !== undefined && !next.startsWith("-");
  if (grammar.booleans !== null) return !grammar.booleans.has(name);
  return grammar.values.has(name);
}

/** オプションを飛ばした位置。`--` で終わる。 */
function skipOptions(words: readonly string[], from: number, grammar: Grammar | undefined): number {
  let at = from;
  while (at < words.length && words[at]!.startsWith("-") && words[at] !== "-") {
    const option = words[at]!;
    if (option === "--") return at + 1;
    if (grammar?.bundles && !option.startsWith("--") && option.length > 2) {
      // 短いオプションの組（`sudo -Eu root`）。値を取るものが組の最後なら、次の語が値
      at += 1;
      for (let i = 1; i < option.length; i += 1) {
        if (!takesValue(grammar, `-${option[i]}`, "x")) continue;
        if (i === option.length - 1) at += 1;
        break;
      }
      continue;
    }
    const [key, attached] = splitOption(option, grammar);
    at += attached === null && takesValue(grammar, key, words[at + 1]) ? 2 : 1;
  }
  return at;
}

/**
 * シェルに渡すコマンドの文字列（`bash -c '<コマンド>'`、`-lc`、`su -c <コマンド>`）。なければ null。
 * `-c` が値を取る文法（su）なら、その値。値を取らなければ、`-c` の後の最初の位置の引数（引数がスクリプトのファイルなら null）。
 */
function shellString(words: readonly string[], from: number, grammar: Grammar | undefined): string | null {
  const valued = takesValue(grammar, "-c", "x");
  let command = false;
  for (let at = from; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") break;
    if (word.startsWith("--")) {
      const [key, attached] = splitOption(word, grammar);
      if ((grammar?.canon(key) ?? key) === (grammar?.canon("-c") ?? "-c") || key === "--command") {
        if (attached !== null) return attached;
        if (valued) return words[at + 1] ?? null;
        command = true;
      } else if (attached === null && takesValue(grammar, key, words[at + 1])) at += 1;
      continue;
    }
    if (word.startsWith("-") && word !== "-") {
      if (word === "-c" || (grammar?.bundles && /^-[a-zA-Z]+$/.test(word) && word.includes("c"))) {
        if (valued && word === "-c") return words[at + 1] ?? null;
        command = true;
      } else if (takesValue(grammar, word.slice(0, 2), words[at + 1]) && word.length === 2) at += 1;
      continue;
    }
    if (word.startsWith("+") || word === "-") continue;
    if (command) return word;
    if (valued) continue;
    return null;
  }
  return null;
}

// 段を文法で読む

/** 段のオプション。`grammar` は読んだときの文法の名前（`git`・`git push`）。 */
/** `expanded` は、値の語が置き換え・展開（`$(…)`・`$VAR` など）を含むか（`SimpleCommand.expanded`）。 */
export type OptionToken = { name: string; canon: string; value: string | null; grammar: string; read: Grammar | undefined; expanded?: boolean };
/** 段を文法で読んだもの。`positionals` は位置の引数（サブコマンドも入る）、`at` はそれぞれの語の位置。 */
export type ParsedStage = { positionals: string[]; at: number[]; options: OptionToken[] };

/** 文法は 3 段まで（`gh`・`gh pr`・`gh pr merge`）。 */
const MAX_LEVELS = 3;

function parseStage(stage: Stage, set: RuleSet): ParsedStage {
  const words = stage.args;
  const path = [stage.name];
  let key = stage.name;
  let grammar = set.grammars.get(key);
  const positionals: string[] = [];
  const at: number[] = [];
  const options: OptionToken[] = [];
  let stopped = false;
  // 値の語（`at` は段の引数での位置）が展開を含めば `expanded` を付ける
  const expanded = new Set(stage.simple.expanded.map((index) => index - stage.from));
  const push = (name: string, value: string | null, at = -1) =>
    options.push({ name, canon: grammar?.canon(name) ?? name, value, grammar: key, read: grammar, ...(value !== null && expanded.has(at) ? { expanded: true } : {}) });
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (stopped || word === "-" || !word.startsWith("-")) {
      if (!stopped && path.length < MAX_LEVELS) {
        path.push(word);
        const deeper = path.join(" ");
        const found = set.grammars.get(deeper);
        if (found) {
          key = deeper;
          grammar = found;
        } else if (grammar?.stop) stopped = true;
      } else if (!stopped && grammar?.stop) stopped = true;
      positionals.push(word);
      at.push(i);
      continue;
    }
    if (word === "--") {
      for (let j = i + 1; j < words.length; j += 1) {
        positionals.push(words[j]!);
        at.push(j);
      }
      break;
    }
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = eq < 0 ? word : word.slice(0, eq);
      let value: string | null = eq < 0 ? null : word.slice(eq + 1);
      if (value === null && takesValue(grammar, name, words[i + 1])) value = words[(i += 1)] ?? "";
      push(name, value, i);
      continue;
    }
    if (word.length === 2) {
      const value = takesValue(grammar, word, words[i + 1]) ? (words[(i += 1)] ?? "") : null;
      push(word, value, i);
      continue;
    }
    if (grammar?.bundles) {
      // 短いオプションの組（`-uf`、`-itv /:/host`、`-v/:/host`）。値を取るものの後ろは値
      for (let j = 1; j < word.length; j += 1) {
        const name = `-${word[j]}`;
        if (takesValue(grammar, name, "x")) {
          const rest = word.slice(j + 1).replace(/^=/, "");
          const value = rest || (words[(i += 1)] ?? "");
          push(name, value, i);
          break;
        }
        push(name, null);
      }
      continue;
    }
    const [name, attached] = splitOption(word, grammar);
    push(name, attached, i);
  }
  return { positionals, at, options };
}

// 条件

type Alt = { when: When; subLength: number; checks: Record<string, Json>; deferred: Array<{ check: string; data: Json }>; item: Record<string, Json> | null };

/** オプションの名前が段のオプションに当たるか（別名も同じに見る）。 */
export function sameOption(token: OptionToken, name: string): boolean {
  return token.canon === (token.read?.canon(name) ?? name);
}

function hasOption(parsed: ParsedStage, list: unknown): boolean {
  return strings(list).some((name) => parsed.options.some((token) => sameOption(token, name)));
}

function optionMatches(parsed: ParsedStage, spec: unknown): boolean {
  if (!isRecord(spec)) return false;
  return Object.entries(spec).some(([name, expected]) => {
    const wanted = strings(expected).map((value) => value.toLowerCase());
    return parsed.options.some((token) => sameOption(token, name) && token.value !== null && wanted.includes(token.value.toLowerCase()));
  });
}

function argMatches(args: readonly string[], spec: unknown): boolean {
  if (!isRecord(spec)) return false;
  const test = (arg: string | undefined) => {
    if (arg === undefined) return false;
    if (typeof spec.equals === "string" && arg !== spec.equals) return false;
    if (typeof spec.prefix === "string" && !arg.startsWith(spec.prefix)) return false;
    if (spec.in !== undefined && !strings(spec.in).includes(arg)) return false;
    return true;
  };
  if (typeof spec.at === "number") return test(args[spec.at - 1]);
  if (typeof spec.from === "number") return args.slice(spec.from - 1).some(test);
  if (spec.any === true) return args.some(test);
  return false;
}

function subMatches(positionals: readonly string[], sub: unknown): number | null {
  if (sub === undefined) return 0;
  if (!Array.isArray(sub)) return null;
  for (let i = 0; i < sub.length; i += 1) {
    const word = positionals[i];
    if (word === undefined || !strings(sub[i]).includes(word)) return null;
  }
  return sub.length;
}

/** コードの判定に渡す、決まった項目のほかの項目。 */
function checkArgs(when: When): Record<string, unknown> {
  return Object.fromEntries(Object.entries(when).filter(([key]) => !WHEN_KEYS.has(key)));
}

/** 判定を見るルールの剥がし方と、ルールの全体。 */
type CheckScope = { unwrap: Unwrap; set: RuleSet };

function checkInput(stage: Stage, parsed: () => ParsedStage, subLength: number, when: When, scope: CheckScope): CheckInput {
  // 段を読み解くのは、判定が parsed を使うときだけ（条件にコマンドの名前のないルールは、どの段でも判定が走る）
  return {
    stage,
    get parsed() {
      return parsed();
    },
    subLength,
    args: checkArgs(when),
    unwrap: scope.unwrap,
    piped: () => pipedStages(stage, scope),
  };
}

/**
 * パイプの先の単純なコマンドを、ルールの剥がし方で剥がした段（ラッパーから順に。`env -S`・`bash -c` などの中も読み直す）。パイプでなければ空。
 * `script` は、標準入力をスクリプトとして読む形か（`stdinScript`）。
 */
function pipedStages(stage: Stage, { unwrap, set }: CheckScope): Array<{ name: string; script: boolean; wrapper: boolean }> {
  const next = stage.simple.piped ? stage.commands[stage.index + 1] : undefined;
  if (!next) return [];
  return simpleStages(next, stage.commands, stage.index + 1, unwrap, set, 0, [], { unclear: false }).map((piped) => ({
    name: piped.name,
    wrapper: piped.wrapper !== null,
    script: stdinScript(piped.args, set.grammars.get(piped.name)),
  }));
}

/**
 * シェルが標準入力をスクリプトとして読む形か。`-c`（`-lc` も）があれば、引数をスクリプトのファイルとして渡していれば（`-s` がなければ）偽。
 * `-c` が値を取る文法（su）は、利用者を替えるコマンドで、シェルとして標準入力を読む形ではないので偽。
 */
function stdinScript(args: readonly string[], grammar: Grammar | undefined): boolean {
  if (takesValue(grammar, "-c", "x")) return false;
  let stdin = false;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (word === "--") return stdin || at === args.length - 1;
    if (word.startsWith("--")) {
      if (word === "--command" || word.startsWith("--command=")) return false;
      if (!word.includes("=") && takesValue(grammar, word, args[at + 1])) at += 1;
      continue;
    }
    if (/^[-+][a-zA-Z]+$/.test(word)) {
      if (word.startsWith("-") && word.includes("c")) return false;
      if (word.startsWith("-") && word.includes("s")) stdin = true;
      // `-o <名前>`・`+O <名前>` は、値を取る
      if (word.length === 2 && takesValue(grammar, `-${word[1]}`, args[at + 1])) at += 1;
      continue;
    }
    // 位置の引数。`-` は標準入力、ほかは `-s` がなければスクリプトのファイル
    return stdin || word === "-";
  }
  return true;
}

/** 段に、コマンドだけで決まる条件が合うか。合えば、結果で決まる判定（`deferred`）と、`each` の組の条件（`item`）を返す。 */
function staticAlt(when: When, stage: Stage, parsed: () => ParsedStage, scope: CheckScope): Alt | null {
  if (when.command !== undefined && !strings(when.command).includes(stage.name)) return null;
  const needs = ["sub", "has", "lacks", "option", "no_option", "arg", "no_arg"].some((key) => when[key] !== undefined);
  const read = needs || (typeof when.check === "string" && when.command !== undefined) ? parsed() : null;
  const subLength = read ? subMatches(read.positionals, when.sub) : 0;
  if (subLength === null) return null;
  if (read) {
    const args = read.positionals.slice(subLength);
    if (when.has !== undefined) {
      const groups: unknown[] = Array.isArray(when.has) && when.has.some(Array.isArray) ? when.has : [when.has];
      if (!groups.every((group) => hasOption(read, group))) return null;
    }
    if (when.lacks !== undefined && hasOption(read, when.lacks)) return null;
    if (when.option !== undefined && !optionMatches(read, when.option)) return null;
    if (when.no_option !== undefined && optionMatches(read, when.no_option)) return null;
    if (when.arg !== undefined && !argMatches(args, when.arg)) return null;
    if (when.no_arg !== undefined && argMatches(args, when.no_arg)) return null;
  }
  if (when.env !== undefined && !strings(when.env).some((name) => name in stage.env)) return null;
  const alt: Alt = { when, subLength, checks: {}, deferred: [], item: isRecord(when.item) ? (when.item as Record<string, Json>) : null };
  if (typeof when.check === "string") {
    const input = checkInput(stage, parsed, subLength, when, scope);
    const check = CHECKS[when.check]!;
    if (isOutputCheck(check)) {
      const data = check.prepare(input);
      if (data === null) return null;
      alt.deferred.push({ check: when.check, data });
    } else {
      const result = check.run(input);
      if (result === null) return null;
      alt.checks[when.check] = result;
    }
  }
  return alt;
}

// ツールを呼んだとき

/** 値の出どころのうち、結果で決まるもの。`check` は合う条件の判定の値、`output` は結果の文を読む判定の値。 */
type Slot = { v: Value } | { check: string; field: string; via?: string; map?: Record<string, string> } | { output: string; field: string; via?: string; map?: Record<string, string> };

/** ルールの 1 つの合う条件の、コマンドで決まったもの。 */
type PreparedAlt = {
  values: Record<string, Slot[]>;
  checks: Record<string, Json>;
  deferred: Array<{ check: string; data: Json }>;
  item: Record<string, Json> | null;
  each: Json | null;
  /** 値の出どころに出る、結果の文を読む判定（`merged-pr` など）。値がコマンドで決まっても、結果の文の並びを進めるために読む。 */
  outputs?: string[];
};

/**
 * ツールを呼んだときに読んだ、ルールの 1 つの当たり。結果が届くまで持つ。
 * `alts` はコマンドで決まる条件が合った合う条件（結果で決まる判定を残したもの）、`ext` はこのルールを書き換えるルールの当たり。
 * `part` は当たった段を含む単純なコマンドの、`readCommands` の並びでの番号（`RulePart`）。
 * `fixed` はコードに残した記録（読み切れないコマンド、解析に時間のかかるコマンド）。
 */
export type Prepared = { rule: string; alts: PreparedAlt[]; ext: Array<{ rule: string; alts: PreparedAlt[] }>; part?: RulePart } | { fixed: "unclear" | "slow" };

/**
 * 記録を検出した単純なコマンド。`index` は `readCommands` の並びでの番号（`$( … )` の中のコマンドも 1 つに数え、外のコマンドの前に並ぶ）。
 * `bash -c` などで読み直した中の段は、その文字列を渡した外の単純なコマンドの番号。
 * `names` は、その並びの全部の単純なコマンドの、代入の後の最初の語。伏せた後のコマンド（`redactCommand`）で字の範囲を引き直すときに、
 * 並びが同じかを確かめる（`partSpan`）。
 */
export type RulePart = { index: number; names: string[] };

/**
 * 伏せた後のコマンド `command` で、`part` の単純なコマンドの字の範囲 `[始め, 終わり)`（振り向けは含めない）。
 * 伏せる前と後とで、単純なコマンドの数と、それぞれの番号の名前がそろうときだけ返す。伏せて中のコマンドが消えた・切り詰めたなどで並びがずれたら null
 * （同じ名前の別の部分に範囲を付けないため）。
 */
export function partSpan(command: string, part: RulePart): [number, number] | null {
  const { commands } = readCommands(command);
  if (!Array.isArray(part.names) || commands.length !== part.names.length) return null;
  if (!commands.every((simple, i) => (simple.words[simple.assigned] ?? "") === part.names[i])) return null;
  const simple = commands[part.index];
  if (!simple) return null;
  const [from, to] = simple.span;
  return from < to && to <= command.length ? [from, to] : null;
}

/** 読み切れないコマンドの字（引用符を外したもの）に、権限を越えるコマンドがありそうか。`su` は 1 語のときだけ、`docker` は `exec`・`run` があるときだけ。 */
function unclearElevation(text: string): boolean {
  if (/\b(?:sudo|doas|pkexec|sudoedit|run0|nsenter)\b/.test(text)) return true;
  if (/(?:^|[\s;&|()`/])su(?=$|[\s;&|()`<>])/.test(text)) return true;
  return /\bdocker\b/.test(text) && /\b(?:exec|run)\b/.test(text);
}

/** ルールのコマンドの名前（読む前の安い絞り込み）。名前のないルールがあれば null（絞らない）。 */
const filters = new WeakMap<RuleSet, RegExp | null>();

function filterOf(set: RuleSet): RegExp | null {
  if (filters.has(set)) return filters.get(set)!;
  const commands = new Set<string>();
  let open = false;
  for (const rule of set.rules) {
    for (const when of rule.when) {
      if (when.command === undefined) open = true;
      for (const name of strings(when.command)) commands.add(name);
    }
  }
  // 左は語の境目を見ない（`env -S'sudo ls'` は字では `-Ssudo` になる）
  // 名前の後ろは区切り（空白・行末・`;&|()<>` と逆引用符）で見る。記号で終わる名前（`g++`）も当たるように
  const names = [...commands].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const filter = open || commands.size === 0 ? null : new RegExp(`(?:${names})(?=$|[\\s;&|()<>\`])`);
  filters.set(set, filter);
  return filter;
}

/**
 * Bash のコマンドから、ルールの当たりを順に取り出す（コマンドだけで決まるところまで）。なければ空。
 * 段（ラッパーを剥がした単純なコマンド）ごとに、すべてのルールを見る。合ったルールは全部出す。`extends` のルールは元の当たりに付ける。
 * 読み切れないコマンドで、字に権限を越えるコマンドがあれば、読めた分に加えて「読み切れないコマンドを実行」を足す。
 */
export function prepareRules(command: string, set: RuleSet = currentRules()): Prepared[] {
  const text = plainText(command);
  // 名前で絞ってから読む。読み切れないかは、字に権限を越えるコマンドがありそうなときだけ読む
  const named = filterOf(set)?.test(text) ?? true;
  if (!named && !unclearElevation(text)) return [];
  const unclear = unclearElevation(text) && !readCommands(command).readable;
  if (!named) return unclear ? [{ fixed: "unclear" }] : [];
  const bases = set.rules.filter((rule) => rule.extends.length === 0);
  const extensions = set.rules.filter((rule) => rule.extends.length > 0);
  const stagesBy = new Map<string, Stage[]>();
  const hits: Array<{ key: number[]; order: number; prepared: Prepared }> = [];
  // 読み直した中の文字列（`bash -c`・`eval`・`su -c`・`env -S`・`watch`）が読み切れないときも「読み切れないコマンド」にする
  const seen: Seen = { unclear: false };
  // readCommands の並びの単純なコマンド（段の key の頭が、その番号）。伏せた後で並びが同じかを確かめるため、全部の名前を持つ
  const outer = readCommands(command).commands;
  const names = outer.map((simple) => simple.words[simple.assigned] ?? "");
  const partOf = (stage: Stage): RulePart | null => (outer[stage.key[0]!] ? { index: stage.key[0]!, names } : null);
  bases.forEach((rule, order) => {
    let stages = stagesBy.get(rule.unwrap);
    if (!stages) stagesBy.set(rule.unwrap, (stages = stagesOf(command, set.unwraps.get(rule.unwrap)!, set, 0, [], seen)));
    const scope: CheckScope = { unwrap: set.unwraps.get(rule.unwrap)!, set };
    for (const stage of stages) {
      const parsed = () => stage.parsed(set);
      const alts = rule.when.flatMap((when) => {
        const alt = staticAlt(when, stage, parsed, scope);
        return alt ? [prepareAlt(rule, alt, stage, parsed, scope)] : [];
      });
      if (!alts.length) continue;
      const ext = extensions.flatMap((other) => {
        if (!other.extends.includes(rule.id)) return [];
        const otherScope: CheckScope = { unwrap: set.unwraps.get(other.unwrap)!, set };
        const extAlts = other.when.flatMap((when) => {
          const alt = staticAlt(when, stage, parsed, otherScope);
          return alt ? [prepareAlt(other, alt, stage, parsed, otherScope)] : [];
        });
        return extAlts.length ? [{ rule: other.id, alts: extAlts }] : [];
      });
      const part = partOf(stage);
      hits.push({ key: stage.key, order, prepared: { rule: rule.id, alts, ext, ...(part ? { part } : {}) } });
    }
  });
  hits.sort((a, b) => compareKeys(a.key, b.key) || a.order - b.order);
  const prepared = hits.map((hit) => hit.prepared);
  if (unclear || seen.unclear) prepared.push({ fixed: "unclear" });
  return prepared;
}

function compareKeys(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** 合う条件ごとに、値の出どころをコマンドで読めるところまで読む。 */
function prepareAlt(rule: Rule, alt: Alt, stage: Stage, parsed: () => ParsedStage, scope: CheckScope): PreparedAlt {
  const values: Record<string, Slot[]> = {};
  for (const [name, sources] of Object.entries(rule.take)) {
    const slots: Slot[] = [];
    for (const source of sources) {
      const via = typeof source.via === "string" ? source.via : undefined;
      const map = isRecord(source.map) ? (source.map as Record<string, string>) : undefined;
      if (typeof source.output === "string") {
        slots.push({ output: source.output, field: String(source.field ?? ""), ...(via ? { via } : {}), ...(map ? { map } : {}) });
        continue;
      }
      if (typeof source.check === "string") {
        const field = String(source.field ?? "");
        if (source.check in alt.checks) {
          const value = fieldValue(alt.checks[source.check], field);
          const done = value === null ? null : transform(value, via, map);
          if (done !== null) {
            slots.push({ v: done });
            break;
          }
        } else if (alt.deferred.some((item) => item.check === source.check)) {
          slots.push({ check: source.check, field, ...(via ? { via } : {}), ...(map ? { map } : {}) });
        }
        continue;
      }
      if (typeof source.unless_sub === "string" && parsed().positionals.slice(0, alt.subLength).includes(source.unless_sub)) continue;
      // タイトルは、展開を含む語から取らない（展開した後の字が分からず、欠けたタイトルになる）
      const raw = staticValue(source, stage, parsed, alt.subLength, name === "title");
      const done = raw === null ? null : transform(raw, via, map);
      if (done !== null) {
        slots.push({ v: done });
        break;
      }
    }
    if (slots.length) values[name] = slots;
  }
  if (!("command" in values)) values.command = [{ v: stage.name }];
  let each: Json | null = null;
  if (rule.each !== null) {
    const check = CHECKS[rule.each]!;
    each = isOutputCheck(check) ? check.prepare(checkInput(stage, parsed, alt.subLength, alt.when, scope)) : null;
  }
  const outputs = [...new Set(Object.values(rule.take).flatMap((sources) => sources.flatMap((source) => (typeof source.output === "string" ? [source.output] : []))))];
  return { values, checks: alt.checks, deferred: alt.deferred, item: alt.item, each, ...(outputs.length ? { outputs } : {}) };
}

/** コマンドで決まる値の出どころ（`command`・`sub`・`subs`・`arg`・`arg_from`・`option`・`env`）。`literal` なら、展開を含むオプションの値は取らない。 */
function staticValue(source: Source, stage: Stage, parsed: () => ParsedStage, subLength: number, literal = false): Value | null {
  if (source.command === true) return stage.name;
  if (typeof source.env === "string") return stage.env[source.env] ?? null;
  const read = parsed();
  if (typeof source.sub === "number") return read.positionals[source.sub - 1] ?? null;
  if (typeof source.subs === "number") {
    const words = read.positionals.slice(0, source.subs);
    return words.length === source.subs ? words.join(" ") : null;
  }
  const args = read.positionals.slice(subLength);
  if (typeof source.arg === "number") return args[source.arg - 1] ?? null;
  if (typeof source.arg_from === "number") {
    const rest = args.slice(source.arg_from - 1);
    return rest.length ? rest : null;
  }
  if (typeof source.option === "string") {
    const of = typeof source.of === "string" ? source.of : null;
    const found = read.options.filter((token) => (of === null || token.grammar === of) && sameOption(token, source.option as string) && token.value !== null).at(-1);
    return literal && found?.expanded ? null : (found?.value ?? null);
  }
  return null;
}

function fieldValue(result: Json | undefined, field: string): Value | null {
  if (!isRecord(result)) return null;
  const value = result[field];
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(String);
  return null;
}

function transform(value: Value, via: string | undefined, map: Record<string, string> | undefined): Value | null {
  let result: Value | null = value;
  if (via !== undefined) {
    if (typeof result !== "string") return null;
    result = VIA[via]!(result);
  }
  if (result === null || result === "" || (Array.isArray(result) && result.length === 0)) return null;
  if (map !== undefined && typeof result === "string") result = map[result] ?? result;
  return result;
}

// 結果が届いたとき

/** 検出した記録（差し込む前）。`rule` はルールの id（コードに残した記録は null）、`base` は `extends` で書き換えた元のルールの id。`values` は差し込む値。 */
export type RuleMatch = {
  rule: string | null;
  base?: string;
  kind: "github" | "command";
  tags: string[];
  text: string[];
  url: string[];
  require: string[];
  values: Record<string, Value>;
  /** 検出した単純なコマンド（`Prepared` の `part`）。コードに残した記録は持たない。 */
  part?: RulePart;
};

/** コードに残した記録。 */
const FIXED: Record<"unclear" | "slow", RuleMatch> = {
  unclear: { rule: null, kind: "command", tags: ["shell", "danger"], text: ["読み切れないコマンドを実行"], url: [], require: [], values: {} },
  slow: { rule: null, kind: "command", tags: ["shell", "danger"], text: ["解析に時間のかかるコマンドを実行"], url: [], require: [], values: {} },
};

/**
 * 結果が届いたツールの呼び出しの当たりから、記録を出す。`failed` はツールの結果が失敗か、`rejected` は権限の判断やフックで止められたか。
 * `fire = "ok"` のルールは失敗したら出さず、`"done"` のルールは止められたら出さない。
 */
export function finishRules(prepared: readonly Prepared[], output: string, outcome: { failed: boolean; rejected: boolean }, set: RuleSet = currentRules()): RuleMatch[] {
  const state = new OutputState(output);
  const matches: RuleMatch[] = [];
  for (const hit of prepared) {
    if ("fixed" in hit) {
      if (!outcome.rejected) matches.push(structuredClone(FIXED[hit.fixed]));
      continue;
    }
    const rule = set.byId.get(hit.rule);
    if (!rule) continue;
    if (rule.fire === "ok" ? outcome.failed : outcome.rejected) continue;
    const chosen = chooseAlt(hit.alts, state, null);
    if (!chosen) continue;
    const values = resolveValues(chosen.alt, chosen.results, state);
    const items: Array<Record<string, Json>> = rule.each === null ? [{}] : chosen.alt.each === null ? [] : itemsOf(rule.each, chosen.alt.each, state);
    for (const item of items) {
      let match: RuleMatch = {
        rule: rule.id,
        kind: rule.kind,
        tags: [...rule.tags],
        text: [...rule.text],
        url: [...rule.url],
        require: [...rule.require],
        values: { ...valuesOfItem(item), ...values },
        ...(hit.part ? { part: hit.part } : {}),
      };
      for (const ext of hit.ext) {
        const other = set.byId.get(ext.rule);
        if (!other) continue;
        const extChosen = chooseAlt(ext.alts, state, item);
        if (!extChosen) continue;
        const extValues = resolveValues(extChosen.alt, extChosen.results, state);
        const text = other.text.length ? [...other.text] : match.text;
        match = {
          rule: other.id,
          ...((match.base ?? match.rule) !== null ? { base: (match.base ?? match.rule)! } : {}),
          kind: match.kind,
          tags: [...new Set([...match.tags, ...other.tags])],
          text: text.map((template) => template + other.suffix),
          url: other.url.length ? [...other.url] : match.url,
          require: [...new Set([...match.require, ...other.require])],
          values: { ...match.values, ...extValues },
          ...(match.part ? { part: match.part } : {}),
        };
      }
      matches.push(match);
    }
  }
  return matches;
}

/** 合う条件のうち、結果で決まる判定もすべて合う最初のもの。`item` は `each` の組（組の条件を見る）。 */
function chooseAlt(alts: readonly PreparedAlt[], state: OutputState, item: Record<string, Json> | null): { alt: PreparedAlt; results: Record<string, Json> } | null {
  for (const alt of alts) {
    if (alt.item !== null && (item === null || !Object.entries(alt.item).every(([key, value]) => item[key] === value))) continue;
    const results: Record<string, Json> = { ...alt.checks };
    let ok = true;
    for (const { check, data } of alt.deferred) {
      const found = CHECKS[check]!;
      const result = isOutputCheck(found) ? found.finish(data, state) : null;
      if (result === null || Array.isArray(result)) {
        ok = false;
        break;
      }
      results[check] = result;
    }
    if (ok) return { alt, results };
  }
  return null;
}

function resolveValues(alt: PreparedAlt, results: Record<string, Json>, state: OutputState): Record<string, Value> {
  const values: Record<string, Value> = {};
  // 結果の文を読む判定は、1 つの当たりで 1 回だけ読む（並びを進める判定があるため）
  const outputs = new Map<string, Json | null>();
  for (const [name, slots] of Object.entries(alt.values)) {
    for (const slot of slots) {
      let value: Value | null = null;
      if ("v" in slot) value = slot.v;
      else if ("check" in slot) {
        const raw = fieldValue(results[slot.check], slot.field);
        value = raw === null ? null : transform(raw, slot.via, slot.map);
      } else {
        if (!outputs.has(slot.output)) {
          const check = CHECKS[slot.output]!;
          // 判定には、それまでに決まった値（`number` など）を渡す
          const result = isOutputCheck(check) ? check.finish({ values }, state) : null;
          outputs.set(slot.output, Array.isArray(result) ? null : result);
        }
        const raw = fieldValue(outputs.get(slot.output) ?? undefined, slot.field);
        value = raw === null ? null : transform(raw, slot.via, slot.map);
      }
      if (value !== null) {
        values[name] = value;
        break;
      }
    }
  }
  // 値がコマンドで決まって読まなかった判定も、結果の文の並び（番号の合う行など）を進める
  for (const name of alt.outputs ?? []) {
    if (outputs.has(name)) continue;
    const check = CHECKS[name]!;
    if (isOutputCheck(check)) check.finish({ values }, state);
  }
  return values;
}

function itemsOf(each: string, data: Json, state: OutputState): Array<Record<string, Json>> {
  const check = CHECKS[each]!;
  if (!isOutputCheck(check)) return [];
  const result = check.finish(data, state);
  return Array.isArray(result) ? result.filter(isRecord) as Array<Record<string, Json>> : [];
}

function valuesOfItem(item: Record<string, Json>): Record<string, Value> {
  const values: Record<string, Value> = {};
  for (const [key, value] of Object.entries(item)) {
    if (typeof value === "string" && value) values[key] = value;
    else if (typeof value === "number") values[key] = String(value);
  }
  return values;
}

// 差し込み

/** 差し込んだ記録。`title` は取り出した値の `title`（issue・PR のタイトル。取れたときだけ）、`repo` は `{repo_full}`。 */
export type RenderedEvent = { text: string; tags: string[]; url: string | null; rule: string | null; kind: "github" | "command"; title?: string; repo?: string };

/**
 * 検出した記録に値を差し込む。`text` と `url` は、差し込みがすべて埋まる最初のものを使う（空の値は埋まらないとみなす）。文が埋まらなければ null。
 * `{repo_label}` は、repo（なければ `git -C` のパス `path` のリポジトリ）が人格のリポジトリなら空、違えば repos.json の短縮名、なければ owner/repo。
 * `{repo_full}` は、repo、なければ `path` のリポジトリ、なければ人格のリポジトリ。GitHub のリポジトリの名前は大文字と小文字を区別しない。
 * `withRepo` なら、記録に `{repo_full}` を `repo` として添える。
 */
export function renderMatch(match: RuleMatch, context: RuleContext, withRepo = false): RenderedEvent | null {
  for (const name of match.require) if (!present(match.values[name])) return null;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const repo = typeof match.values.repo === "string" ? match.values.repo : null;
  const path = typeof match.values.path === "string" ? match.values.path : null;
  const full = repo ?? (path !== null ? repoAt(path, context.repos)?.full : undefined) ?? context.own;
  const label = same(full, context.own) ? "" : (context.repos.find((item) => same(item.full, full))?.name ?? full);
  const values: Record<string, Value> = { ...match.values, repo_label: label, repo_full: full };
  const text = firstFilled(match.text, values);
  if (text === null) return null;
  const title = typeof match.values.title === "string" ? match.values.title.trim() : "";
  return {
    text,
    tags: match.tags,
    url: firstFilled(match.url, values),
    rule: match.rule,
    kind: match.kind,
    ...(title !== "" ? { title } : {}),
    ...(withRepo ? { repo: full } : {}),
  };
}

function present(value: Value | undefined): boolean {
  return value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);
}

function firstFilled(templates: readonly string[], values: Record<string, Value>): string | null {
  for (const template of templates) {
    let ok = true;
    const filled = template.replace(/\{([A-Za-z0-9_]+)(?:\|([a-z]+))?\}/g, (_, name: string, filter: string | undefined) => {
      const value = values[name];
      if (!present(value)) {
        ok = false;
        return "";
      }
      const parts = Array.isArray(value) ? value.map(String) : [String(value)];
      if (filter === "path") return parts.join("/").split("/").map(encodeURIComponent).join("/");
      return parts.join("、");
    });
    if (ok) return filled;
  }
  return null;
}

/** コマンドの段ごとの、コマンドの名前と、頭から 2 つまでの位置の引数（サブコマンドらしい語）。ラッパーの段は、ラッパーの語だけ。`den filter build` が `--help` を集めるのに使う。 */
export function commandPaths(command: string, set: RuleSet, unwrap = "elevated"): string[][] {
  const found = set.unwraps.get(unwrap);
  if (!found) return [];
  // ラッパーの段は、ラッパーの語だけ（後ろの語は内側の段で見るので、サブコマンドを付けない）
  return stagesOf(command, found, set).map((stage) => (stage.wrapper !== null ? stage.wrapper.split(" ") : [stage.name, ...parseStage(stage, set).positionals.slice(0, 2)]));
}

/** コマンドと結果から、記録を差し込んだところまで出す（例を確かめるとき、テスト）。 */
export function ruleEvents(command: string, output: string, set: RuleSet, context: RuleContext = set.context): RenderedEvent[] {
  return finishRules(prepareRules(command, set), output, { failed: false, rejected: false }, set).flatMap((match) => {
    const event = renderMatch(match, context);
    return event ? [event] : [];
  });
}
