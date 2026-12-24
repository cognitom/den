/**
 * 共有のメモリ（#644）。リポジトリによらない学びを、メモリの置き場所の `_shared/` に 1 項目 1 ファイル（`<名前>.md`。今のメモリと同じ形）で置く。
 * 各リポジトリのメモリの場所（`memory/<短縮名>/`）の `MEMORY.md` に、項目ごとに `- [タイトル](../_shared/<名前>.md) — 要点` の行を 1 行ずつ並べる。
 * 項目を足す・消す・書き換えると、見回り（`sync`）で各 `MEMORY.md` の行をそろえる。リポジトリのメモリの場所を作ったときにも、その場所にそろえる。
 * 見回りでは、`repos.json` のリポジトリでメモリの場所がまだないものも、作って（前の場所をコピーしてから）行を並べる（#659）。
 * `repos.json` からリポジトリを外しても、`_shared/` は消さない（`pruneMemory` は短縮名の形のディレクトリだけを消す）。
 * 会議は項目を `write` で書く（#985）。新しい項目は、項目の数がメモリの容量に達していれば断る。
 * 項目にはコアルールの印を付けられる（#1101。フロントマターの `metadata.core`）。印はコンソールからだけ付け外しし、会議はコアルールの項目を書き換え・消しできない。
 * 議長はコアルールの直しの案を出し（`propose`。`_shared/<名前>.proposed.md` に置く）、利用者がコンソールで承認すると入れ替わる（`applyProposal`）。
 * 同梱ルール（#1300。`bundled-rules.ts`）も同じ形で届ける。den が `_den/<名前>.md` に置き（den の版の文に置き直し、版にないファイルは消す）、
 * `MEMORY.md` に `- [タイトル](../_den/<名前>.md) — 要点` の行を並べる。会議のツールでは書き換え・消しできず、メモリの容量に数えない。
 * 行は、リポジトリのメモリの場所には見回りと起動のたびに、サポートのメモリの場所（`_support/`）にはサポートを起動するたびにそろえる。
 */
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BundledRule } from "./bundled-rules.ts";
import { DenError } from "../state/errors.ts";
import { isDir, isFile, readOptional, writeAtomic } from "./fs-util.ts";
import { SHORT_NAME } from "./repos.ts";

/** 共有のメモリのディレクトリの名前（メモリの置き場所の直下）。 */
export const SHARED_DIR = "_shared";
/** 同梱ルールのディレクトリの名前（メモリの置き場所の直下）。den だけが書く。 */
export const BUNDLED_DIR = "_den";
/** 項目の名前（ファイル名から `.md` を除いたもの）の形。 */
const ITEM_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** メモリの索引のファイル。項目にはしない。 */
const INDEX = "MEMORY.md";
/** `MEMORY.md` の、den が書く形の共有のメモリと同梱ルールの行（`indexLine`）。1 つ目のくくりがディレクトリ、2 つ目が名前。ほかの形の行には手を付けない。 */
const INDEX_LINE = /^- \[[^\]]*\]\(\.\.\/(_shared|_den)\/([A-Za-z0-9][A-Za-z0-9_-]*)\.md\)( — .*)?$/;
/** コアルールの直しの案のファイルの名前の末尾（`<名前>.proposed.md`）。項目の名前には `.` が入らないので、項目には数えない。 */
const PROPOSED = ".proposed.md";

/** 上げた元。`repo` はリポジトリの短縮名、`persona` は人格の id（分からなければ null）。 */
export type SharedFrom = { repo: string; persona: string | null };

/** `list_shared_memory` の 1 項目。時刻はエポックからのミリ秒。 */
export type SharedItem = {
  name: string;
  title: string;
  description: string;
  type: string | null;
  created_at: number;
  updated_at: number;
  from: SharedFrom | null;
  /** コアルールなら true。 */
  core: boolean;
  /** `MEMORY.md` に並べる行（`indexLine`）の字数。 */
  index_chars: number;
};

/** 種類（フロントマターの `metadata.type`）。 */
export const SHARED_TYPES = ["feedback", "user"] as const;

/** 会議が書く 1 項目（`write_shared_memory`）。 */
export type SharedInput = { name?: unknown; title?: unknown; description?: unknown; type?: unknown; text?: unknown; from_repo?: unknown; from_persona?: unknown };

/** `list_shared_memory` の `bundled` の 1 項目（同梱ルール）。 */
export type BundledItem = { name: string; title: string; description: string; index_chars: number };

/** `get_shared_memory` の結果。`text` は前付け（frontmatter）を除いた本文。`bundled` は同梱ルールなら true（`type` は null）。 */
export type SharedDetail = { name: string; title: string; description: string; type: string | null; text: string; bundled: boolean };

/** `MEMORY.md` に並べる 1 行の元。`dir` は置き場所のディレクトリ（省けば共有のメモリ）。 */
type IndexItem = { name: string; title: string; description: string; dir?: typeof SHARED_DIR | typeof BUNDLED_DIR };

/** メモリの置き場所 `root` の共有のメモリのディレクトリ。 */
export function sharedDirOf(root: string): string {
  return join(root, SHARED_DIR);
}

/**
 * 共有のメモリの 1 ファイルの前付けを読む。`---` で挟んだ頭の `key: value` と、`metadata:` の下の字下げした `key: value` だけを読む（値の両端の引用符は落とす）。
 * 前付けがなければ空で、本文は全体。
 */
export function parseFrontmatter(text: string): { fields: Record<string, string>; metadata: Record<string, string>; body: string } {
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { fields, metadata, body: text };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return { fields, metadata, body: text };
  let inMetadata = false;
  for (const line of lines.slice(1, end)) {
    const match = /^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, indent, key, raw] = match as unknown as [string, string, string, string];
    const value = unquote(raw.trim());
    if (indent.length === 0) {
      inMetadata = key === "metadata" && value === "";
      if (!inMetadata) fields[key] = value;
    } else if (inMetadata) {
      metadata[key] = value;
    }
  }
  return { fields, metadata, body: lines.slice(end + 1).join("\n").replace(/^\n+/, "") };
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) return value.slice(1, -1);
  return value;
}

/** 時刻の値（エポックからのミリ秒か、日時の文字列）。読めなければ null。 */
function timeOf(value: string | undefined): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

/** `MEMORY.md` に並べる 1 行。タイトルの `[]` と改行は、行が崩れないように替える。 */
export function indexLine(item: IndexItem): string {
  const flat = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();
  const title = flat(item.title).replace(/\[/g, "［").replace(/\]/g, "］") || item.name;
  const description = flat(item.description);
  return `- [${title}](../${item.dir ?? SHARED_DIR}/${item.name}.md)${description ? ` — ${description}` : ""}`;
}

/** `alignIndex` が行を見分けるキー。共有のメモリは名前、同梱ルールは `_den/<名前>`。 */
function indexKey(dir: string, name: string): string {
  return dir === BUNDLED_DIR ? `${BUNDLED_DIR}/${name}` : name;
}

/** 同梱ルール `rule` の、一覧に載せる項目（タイトルがなければ名前）。 */
function bundledItem(rule: BundledRule): BundledItem {
  const { fields } = parseFrontmatter(rule.text);
  const title = fields.title || rule.name;
  const description = fields.description ?? "";
  return { name: rule.name, title, description, index_chars: charsOf(indexLine({ name: rule.name, title, description, dir: BUNDLED_DIR })) };
}

/** 字数（コードポイントの数）。 */
function charsOf(text: string): number {
  return [...text].length;
}

/** フロントマターの 1 行の値。改行は空白にし、両端が引用符の値は、読むときに外されないよう引用符で包む。 */
function frontValue(text: string): string {
  const flat = text.replace(/\s*\n\s*/g, " ").trim();
  return unquote(flat) === flat ? flat : `"${flat}"`;
}

/** 共有の項目のファイルの内容（スキル `den:meeting` のフォーマット）。 */
export function sharedFileText(item: {
  name: string;
  title: string;
  description: string;
  type: string;
  created_at: number;
  updated_at: number;
  from_repo: string | null;
  from_persona: string | null;
  core?: boolean;
  /** 直しの案のファイルだけ: 承認を待つ質問の番号。 */
  question?: number;
  text: string;
}): string {
  const lines = [
    "---",
    `name: ${item.name}`,
    `title: ${frontValue(item.title)}`,
    `description: ${frontValue(item.description)}`,
    "metadata:",
    `  type: ${item.type}`,
    `  created_at: ${item.created_at}`,
    `  updated_at: ${item.updated_at}`,
    ...(item.from_repo ? [`  from_repo: ${frontValue(item.from_repo)}`] : []),
    ...(item.from_persona ? [`  from_persona: ${frontValue(item.from_persona)}`] : []),
    ...(item.core ? ["  core: true"] : []),
    ...(item.question !== undefined ? [`  question: ${item.question}`] : []),
    "---",
    "",
    item.text.trim(),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * 項目のファイルの内容 `text` のコアルールの印（フロントマターの `metadata` の `core: true`）を付ける・外す。ほかの行には手を付けない。
 * 前付けがなければ、付けるときだけ `metadata` だけの前付けを足す。
 */
export function withCore(text: string, core: boolean): string {
  const lines = text.split("\n");
  const end = lines[0]?.trim() === "---" ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : -1;
  if (end < 0) return core ? `---\nmetadata:\n  core: true\n---\n\n${text}` : text;
  const head: string[] = [];
  let inMetadata = false;
  let metadataAt = -1;
  for (const line of lines.slice(1, end)) {
    const match = /^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (match && match[1] === "") {
      inMetadata = match[2] === "metadata" && match[3]!.trim() === "";
      if (inMetadata) metadataAt = head.length;
    } else if (match && inMetadata && match[2] === "core") {
      continue;
    }
    head.push(line);
  }
  if (core) {
    if (metadataAt < 0) head.push("metadata:", "  core: true");
    else head.splice(metadataAt + 1, 0, "  core: true");
  }
  return [lines[0]!, ...head, ...lines.slice(end)].join("\n");
}

/** 会議が書く 1 項目を確かめる。形に合わなければ `invalid`。 */
function checkInput(input: SharedInput): { title: string; description: string; type: string; text: string; fromRepo: string | null; fromPersona: string | null } {
  if (typeof input.title !== "string" || !input.title.trim()) throw new DenError("invalid", "title は空でない文字列です");
  if (typeof input.description !== "string") throw new DenError("invalid", "description は文字列です");
  if (typeof input.type !== "string" || !(SHARED_TYPES as readonly string[]).includes(input.type)) throw new DenError("invalid", `type は ${SHARED_TYPES.join("・")} のどれかです`);
  if (typeof input.text !== "string") throw new DenError("invalid", "text は文字列です");
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    type: input.type,
    text: input.text,
    fromRepo: optionalText(input.from_repo, "from_repo"),
    fromPersona: optionalText(input.from_persona, "from_persona"),
  };
}

function optionalText(value: unknown, key: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new DenError("invalid", `${key} は文字列です`);
  return value.trim() || null;
}

/**
 * `MEMORY.md` の内容 `text` の共有のメモリと同梱ルールの行を `items` にそろえる。今ある行は同じ場所で書き換え、`items` にない項目の行と、同じ項目の 2 行目からは消す。
 * まだない項目の行は末尾に足す（`items` の順）。ほかの行には手を付けない。消した行の数を項目のキー（`indexKey`）ごとに返す。
 */
export function alignIndex(text: string, items: ReadonlyArray<IndexItem>): { text: string; removed: Map<string, number> } {
  const wanted = new Map(items.map((item) => [indexKey(item.dir ?? SHARED_DIR, item.name), indexLine(item)]));
  const placed = new Set<string>();
  const removed = new Map<string, number>();
  const lines = text === "" ? [] : text.split("\n");
  // 末尾の改行で分けた空の行は、足す行の後ろに戻す
  const trailing = lines.length > 0 && lines[lines.length - 1] === "";
  if (trailing) lines.pop();
  const out: string[] = [];
  for (const line of lines) {
    const match = INDEX_LINE.exec(line);
    if (!match) {
      out.push(line);
      continue;
    }
    const name = indexKey(match[1]!, match[2]!);
    const want = wanted.get(name);
    if (want !== undefined && !placed.has(name)) {
      out.push(want);
      placed.add(name);
    } else {
      removed.set(name, (removed.get(name) ?? 0) + 1);
    }
  }
  for (const [name, line] of wanted) if (!placed.has(name)) out.push(line);
  if (out.length === 0) return { text: "", removed };
  return { text: `${out.join("\n")}\n`, removed };
}

/**
 * 共有のメモリ。`root` はメモリの置き場所（`memoryRoot` の返すもの）、`bundled` は den の同梱ルール（`BUNDLED_RULES`）。書き込みは 1 つずつ順に走らせる。
 */
export class SharedMemory {
  readonly root: string;
  private readonly bundled: readonly BundledRule[];
  private chain: Promise<unknown> = Promise.resolve();

  constructor(root: string, bundled: readonly BundledRule[] = []) {
    this.root = root;
    this.bundled = bundled;
  }

  /**
   * 項目の一覧（作った時刻の新しい順、同じなら名前の順）。ディレクトリがなければ空。
   * 同梱ルールは項目に混ぜず、`bundled` に同梱の順で並べる（メモリの容量に数えない）。
   */
  async list(): Promise<{ items: SharedItem[]; bundled: BundledItem[] }> {
    const items = await this.items();
    items.sort((a, b) => b.created_at - a.created_at || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { items, bundled: this.bundled.map(bundledItem) };
  }

  /** 項目 `name` の内容。共有のメモリになければ同梱ルールを探す。どちらにもないか名前の形でなければ `not_found`・`invalid`。 */
  async get(name: unknown): Promise<SharedDetail> {
    const file = this.fileOf(name);
    const own = await readFile(file, "utf8").catch(() => null);
    const bundled = own === null;
    const text = own ?? this.bundledRule(name as string)?.text ?? null;
    if (text === null) throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
    const { fields, metadata, body } = parseFrontmatter(text);
    return { name: name as string, title: fields.title || (name as string), description: fields.description ?? "", type: bundled ? null : metadata.type || null, text: body, bundled };
  }

  /**
   * 項目 `name` のファイルと、各リポジトリの `MEMORY.md` のその行を消す。直しの案のファイルも消す。消した行の数と、
   * 消した案が承認を待っていた質問の番号（`dropped`。案がなければ null。呼んだ側がその承認を取り下げる）を返す。
   */
  async delete(name: unknown): Promise<{ name: string; lines_removed: number; dropped: number | null }> {
    const file = this.fileOf(name);
    return this.serial(async () => {
      try {
        await rm(file);
      } catch {
        // 共有のメモリにない同梱ルールの名前は、同梱ルールを消そうとしたものとして断る
        this.refuseBundled(name as string, "消せません");
        throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
      }
      const dropped = await this.removeProposal(name as string);
      const removed = await this.alignAll();
      return { name: name as string, lines_removed: removed.get(name as string) ?? 0, dropped };
    });
  }

  /**
   * 項目 `name` にコアルールの印を付ける（`core` が true）・外す（`set_shared_memory_core`）。ほかのフロントマターと本文はそのまま。ない項目は `not_found`。
   * 外すときは直しの案のファイルも消し、その案が承認を待っていた質問の番号を `dropped` で返す（呼んだ側がその承認を取り下げる）。
   */
  async setCore(name: unknown, core: unknown): Promise<{ name: string; core: boolean; dropped: number | null }> {
    const file = this.fileOf(name);
    if (typeof core !== "boolean") throw new DenError("invalid", "core は true か false です");
    return this.serial(async () => {
      const text = await readOptional(file);
      if (text === null) {
        this.refuseBundled(name as string, "コアルールの印を付け外しできません");
        throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
      }
      const next = withCore(text, core);
      if (next !== text) {
        const mode = ((await stat(file).catch(() => null))?.mode ?? 0o600) & 0o777;
        await writeAtomic(file, next, mode);
      }
      const dropped = core ? null : await this.removeProposal(name as string);
      return { name: name as string, core, dropped };
    });
  }

  /**
   * 会議で項目を 1 つ書く（`write_shared_memory`）。ファイルをフロントマターごと書き、各 `MEMORY.md` の行をそろえる。
   * 今ある項目は書き換え（作った時刻と、付けなかった元は残す）、ない項目は足す。足すときに、項目の数がメモリの容量 `capacity` に達していれば `conflict`。
   * コアルールの項目は書き換えない（`conflict`。直しの案は `propose`）。`created` は足したなら true、`count` は書いた後の項目の数。
   */
  async write(input: SharedInput, capacity: number, now: number): Promise<{ name: string; created: boolean; count: number; capacity: number }> {
    const file = this.fileOf(input.name);
    const name = input.name as string;
    this.refuseBundled(name, "書き換えません");
    const { title, description, type, text, fromRepo, fromPersona } = checkInput(input);
    return this.serial(async () => {
      const items = await this.items();
      const had = items.find((item) => item.name === name);
      if (had?.core) throw new DenError("conflict", `共有のメモリ ${name} はコアルールなので、書き換えません。直すときは propose_core_rule で案を出し、利用者の承認を待ってください`);
      const count = items.length;
      if (!had && count >= capacity) {
        throw new DenError("conflict", `メモリの容量（${capacity}）に達しています（項目 ${count}）。足す代わりに消す項目を remove_memory で消してから、足してください`);
      }
      const before = had ? parseFrontmatter((await readOptional(file)) ?? "").metadata : {};
      await mkdir(sharedDirOf(this.root), { recursive: true, mode: 0o700 });
      const body = sharedFileText({
        name,
        title,
        description,
        type,
        created_at: had?.created_at ?? now,
        updated_at: now,
        from_repo: fromRepo ?? (before.from_repo || null),
        from_persona: fromPersona ?? (before.from_persona || null),
        text,
      });
      await writeAtomic(file, body, 0o600);
      await this.alignAll();
      return { name, created: !had, count: had ? count : count + 1, capacity };
    });
  }

  /**
   * コアルールの項目の直しの案を置く（`propose_core_rule`）。項目がないと `not_found`、コアルールでなければ `conflict`。
   * `ask` に、同じ項目の承認を待つ前の案の質問の番号（なければ null）を渡して承認を登録・聞き直してもらい、返った番号を案のファイルに書く。
   * 案は `applyProposal` で項目に入れ替える。
   */
  async propose(input: SharedInput, now: number, ask: (previous: number | null, item: SharedItem) => Promise<number>): Promise<{ name: string; question: number }> {
    this.fileOf(input.name);
    const name = input.name as string;
    this.refuseBundled(name, "書き換えません");
    const { title, description, type, text, fromRepo, fromPersona } = checkInput(input);
    return this.serial(async () => {
      const item = (await this.items()).find((one) => one.name === name);
      if (!item) throw new DenError("not_found", `共有のメモリ ${name} はありません`);
      if (!item.core) throw new DenError("conflict", `共有のメモリ ${name} はコアルールではありません。write_shared_memory で書いてください`);
      const proposedFile = this.proposedFileOf(name);
      const was = await readOptional(proposedFile);
      const previous = (await this.proposalOf(name))?.question ?? null;
      const body = (question: number | null) =>
        sharedFileText({
          name,
          title,
          description,
          type,
          created_at: item.created_at,
          updated_at: now,
          from_repo: fromRepo,
          from_persona: fromPersona,
          core: true,
          ...(question === null ? {} : { question }),
          text,
        });
      // 案を先に書いてから承認を登録・聞き直す（書けなければ承認を残さない）。登録できなければ、前の案に戻す
      await writeAtomic(proposedFile, body(previous), 0o600);
      let question: number;
      try {
        question = await ask(previous, item);
      } catch (error) {
        if (was === null) await rm(proposedFile, { force: true });
        else await writeAtomic(proposedFile, was, 0o600);
        throw error;
      }
      if (question !== previous) await writeAtomic(proposedFile, body(question), 0o600);
      return { name, question };
    });
  }

  /** 承認を待つ質問の番号が `question` の直しの案の項目の名前。なければ null。 */
  async proposalFor(question: number): Promise<string | null> {
    const dir = sharedDirOf(this.root);
    if (!(await isDir(dir))) return null;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(PROPOSED)) continue;
      const name = entry.name.slice(0, -PROPOSED.length);
      if (ITEM_NAME.test(name) && (await this.proposalOf(name))?.question === question) return name;
    }
    return null;
  }

  /**
   * 質問 `question` の直しの案を項目に入れ替え（利用者が承認した）、案のファイルを消して各 `MEMORY.md` の行をそろえる。入れ替えた項目の名前を返す（案がなければ null）。
   * 作った時刻と、案に付けなかった元は項目のものを残し、コアルールの印は今の項目のものにする。項目が消えていれば、案だけを消す。
   */
  async applyProposal(question: number, now: number): Promise<string | null> {
    return this.serial(async () => {
      const name = await this.proposalFor(question);
      if (name === null) return null;
      const proposedFile = this.proposedFileOf(name);
      const file = this.fileOf(name);
      const current = await readOptional(file);
      if (current !== null) {
        const proposed = parseFrontmatter((await readOptional(proposedFile)) ?? "");
        const was = parseFrontmatter(current);
        const body = sharedFileText({
          name,
          title: proposed.fields.title || name,
          description: proposed.fields.description ?? "",
          type: proposed.metadata.type || was.metadata.type || "feedback",
          created_at: timeOf(was.metadata.created_at) ?? now,
          updated_at: now,
          from_repo: proposed.metadata.from_repo || was.metadata.from_repo || null,
          from_persona: proposed.metadata.from_persona || was.metadata.from_persona || null,
          core: was.metadata.core === "true",
          text: proposed.body,
        });
        await writeAtomic(file, body, 0o600);
      }
      await rm(proposedFile, { force: true });
      await this.alignAll();
      return current === null ? null : name;
    });
  }

  /** 質問 `question` の直しの案を消す（承認が取り下げられた）。消した案の項目の名前を返す（なければ null）。 */
  async dropProposal(question: number): Promise<string | null> {
    return this.serial(async () => {
      const name = await this.proposalFor(question);
      if (name !== null) await rm(this.proposedFileOf(name), { force: true });
      return name;
    });
  }

  /**
   * 各リポジトリの `MEMORY.md` の行を今の項目にそろえる（見回り）。
   * `prepare` を渡すと、そろえる前に同じ順番待ちの中で走らせる（`repos.json` のリポジトリのメモリの場所を `prepareMemory` で用意するなど）。
   * 場所を作って前の場所をコピーした後に `MEMORY.md` を作るので、コピーは飛ばされない。
   */
  async sync(prepare?: () => Promise<void>): Promise<void> {
    await this.serial(async () => {
      if (prepare) await prepare();
      return this.alignAll();
    });
  }

  /**
   * リポジトリのメモリの場所 `dir` を `prepare`（`prepareMemory`）で用意してから、その `MEMORY.md` の行を今の項目にそろえる（人格を起動するとき）。
   * 見回りのそろえが、用意している間（場所を作ってから前の場所をコピーするまで）に `MEMORY.md` を書かないよう、同じ順番待ちで走らせる。
   * そろえられなくても、ログに出して `prepare` の結果を返す（起動は止めない）。
   */
  async prepareDir<T>(dir: string, prepare: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const result = await prepare();
      // 同梱ルールを置けなくても、行のそろえは続ける
      try {
        await this.placeBundled();
      } catch (error) {
        console.error("memory: 同梱ルールを置けません:", error);
      }
      try {
        await this.alignDir(dir, await this.indexItems());
      } catch (error) {
        console.error(`memory: ${dir}: 共有のメモリの行をそろえられません:`, error);
      }
      return result;
    });
  }

  private fileOf(name: unknown): string {
    if (typeof name !== "string" || !ITEM_NAME.test(name) || name === INDEX.slice(0, -3)) throw new DenError("invalid", "name は共有のメモリの名前（英数字と _・-。MEMORY は除く）です");
    return join(sharedDirOf(this.root), `${name}.md`);
  }

  /** 同梱ルール `name`。なければ undefined。 */
  private bundledRule(name: string): BundledRule | undefined {
    return this.bundled.find((rule) => rule.name === name);
  }

  /** `name` が同梱ルールなら `conflict` で断る（同梱ルールは den の版と一緒に変わり、会議やコンソールでは変えない）。`what` は断る操作（「書き換えません」など）。 */
  private refuseBundled(name: string, what: string): void {
    if (this.bundledRule(name)) throw new DenError("conflict", `${name} は den の同梱ルールなので、${what}。同梱ルールは den の版と一緒に変わります`);
  }

  /**
   * 同梱ルールのファイルを `_den/` に置く。中身が違うファイルだけを書き、同梱ルールにない md は消す（den の版が替わって外れたルール）。順番待ちの中で呼ぶ。
   * 同梱ルールがなければ、ディレクトリを作らない。
   */
  private async placeBundled(): Promise<void> {
    const dir = join(this.root, BUNDLED_DIR);
    if (this.bundled.length === 0 && !(await isDir(dir))) return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const rule of this.bundled) {
      const file = join(dir, `${rule.name}.md`);
      if ((await readOptional(file)) !== rule.text) await writeAtomic(file, rule.text, 0o600);
    }
    const keep = new Set(this.bundled.map((rule) => `${rule.name}.md`));
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md") && !keep.has(entry.name)) await rm(join(dir, entry.name), { force: true });
    }
  }

  /** `MEMORY.md` に並べる行の元。同梱ルールを先に、共有のメモリの項目を後に。 */
  private async indexItems(): Promise<IndexItem[]> {
    const bundled = this.bundled.map((rule) => ({ ...bundledItem(rule), dir: BUNDLED_DIR }) as const);
    return [...bundled, ...(await this.items())];
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** 項目 `name` の直しの案のファイル。 */
  private proposedFileOf(name: string): string {
    return join(sharedDirOf(this.root), `${name}${PROPOSED}`);
  }

  /** 項目 `name` の直しの案の、承認を待つ質問の番号。案がなければ null。 */
  private async proposalOf(name: string): Promise<{ question: number | null } | null> {
    const text = await readOptional(this.proposedFileOf(name));
    if (text === null) return null;
    const raw = parseFrontmatter(text).metadata.question;
    return { question: raw && /^\d+$/.test(raw) ? Number(raw) : null };
  }

  /** 項目 `name` の直しの案のファイルを消し、その案が承認を待っていた質問の番号を返す（案か番号がなければ null）。順番待ちの中で呼ぶ。 */
  private async removeProposal(name: string): Promise<number | null> {
    const question = (await this.proposalOf(name))?.question ?? null;
    await rm(this.proposedFileOf(name), { force: true });
    return question;
  }

  private async items(): Promise<SharedItem[]> {
    const dir = sharedDirOf(this.root);
    if (!(await isDir(dir))) return [];
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== INDEX)
      .map((entry) => entry.name.slice(0, -3))
      .filter((name) => ITEM_NAME.test(name))
      .sort();
    const items: SharedItem[] = [];
    for (const name of names) {
      const file = join(dir, `${name}.md`);
      const [text, info] = await Promise.all([readFile(file, "utf8").catch(() => null), stat(file).catch(() => null)]);
      if (text === null || info === null) continue;
      const { fields, metadata } = parseFrontmatter(text);
      const updated = timeOf(metadata.updated_at) ?? Math.floor(info.mtimeMs);
      const repo = metadata.from_repo;
      const title = fields.title || name;
      const description = fields.description ?? "";
      items.push({
        name,
        title,
        description,
        type: metadata.type || null,
        created_at: timeOf(metadata.created_at) ?? Math.floor(info.birthtimeMs || info.mtimeMs),
        updated_at: updated,
        from: repo ? { repo, persona: metadata.from_persona || null } : null,
        core: metadata.core === "true",
        index_chars: charsOf(indexLine({ name, title, description })),
      });
    }
    return items;
  }

  /**
   * 同梱ルールのファイルを置き、直下の、短縮名の形のディレクトリ（リポジトリのメモリの場所）の `MEMORY.md` をそろえ、消した行の数を項目のキー（`indexKey`）ごとに足し合わせて返す。
   * サポートのメモリの場所は、サポートを起動するとき（`prepareDir`）にそろえる。
   */
  private async alignAll(): Promise<Map<string, number>> {
    const total = new Map<string, number>();
    if (!(await isDir(this.root))) return total;
    // 置けなくても、共有のメモリを変えた後のそろえ（と呼んだ側の承認の取り下げなど）は止めない
    try {
      await this.placeBundled();
    } catch (error) {
      console.error("memory: 同梱ルールを置けません:", error);
    }
    const items = await this.indexItems();
    const dirs = (await readdir(this.root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && SHORT_NAME.test(entry.name)).map((entry) => entry.name);
    for (const name of dirs.sort()) {
      const removed = await this.alignDir(join(this.root, name), items);
      for (const [item, count] of removed) total.set(item, (total.get(item) ?? 0) + count);
    }
    return total;
  }

  /**
   * `dir` の `MEMORY.md` をそろえる。変わるときだけ、隣の一時ファイルに書いて名前を替える（今のファイルの権限のまま。新しく作るなら `0600`）。
   * `MEMORY.md` がなく、並べる行もなければ作らない。書く直前に読み直し、読んだときから変わっていれば（人格のセッションが書いたなど）今回は書かずに次の見回りに回す。
   * 消した行の数は、書いたときだけ返す。
   */
  private async alignDir(dir: string, items: IndexItem[]): Promise<Map<string, number>> {
    if (!(await isDir(dir))) return new Map();
    const file = join(dir, INDEX);
    const before = await readOptional(file);
    const { text, removed } = alignIndex(before ?? "", items);
    if (text === (before ?? "")) return removed;
    const mode = before === null ? 0o600 : ((await stat(file).catch(() => null))?.mode ?? 0o600) & 0o777;
    if ((await readOptional(file)) !== before) return new Map();
    await writeAtomic(file, text, mode);
    return removed;
  }
}
