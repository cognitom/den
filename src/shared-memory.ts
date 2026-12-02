/**
 * 共有のメモリ（#644）。リポジトリによらない学びを、メモリの置き場所の `_shared/` に 1 項目 1 ファイル（`<名前>.md`。今のメモリと同じ形）で置く。
 * 各リポジトリのメモリの場所（`memory/<短縮名>/`）の `MEMORY.md` に、項目ごとに `- [タイトル](../_shared/<名前>.md) — 要点` の行を 1 行ずつ並べる。
 * 項目を足す・消す・書き換えると、見回り（`sync`）で各 `MEMORY.md` の行をそろえる。リポジトリのメモリの場所を作ったときにも、その場所にそろえる。
 * 見回りでは、`repos.json` のリポジトリでメモリの場所がまだないものも、作って（前の場所をコピーしてから）行を並べる（#659）。
 * `repos.json` からリポジトリを外しても、`_shared/` は消さない（`pruneMemory` は短縮名の形のディレクトリだけを消す）。
 * 項目はオフにできる（#648）。オン・オフは設定のディレクトリの `memory.switch` に書き（設定の git に入る）、オフの項目は各 `MEMORY.md` には並べない。ファイルは残す。
 * 会議は項目を `write` で書く（#985）。新しい項目は、オンの項目の数がメモリの容量に達していれば断る。
 */
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { DenError } from "./errors.ts";
import { isDir, isFile, readOptional, writeAtomic } from "./fs-util.ts";
import { SHORT_NAME } from "./repos.ts";
import { offNames, parseSwitch, SwitchFile } from "./switch-file.ts";

/** 共有のメモリのディレクトリの名前（メモリの置き場所の直下）。 */
export const SHARED_DIR = "_shared";
/** 項目の名前（ファイル名から `.md` を除いたもの）の形。 */
const ITEM_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** メモリの索引のファイル。項目にはしない。 */
const INDEX = "MEMORY.md";
/** `MEMORY.md` の、den が書く形の共有のメモリの行（`indexLine`）。1 つ目のくくりが項目の名前。ほかの形の行には手を付けない。 */
const SHARED_LINE = /^- \[[^\]]*\]\(\.\.\/_shared\/([A-Za-z0-9][A-Za-z0-9_-]*)\.md\)( — .*)?$/;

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
  /** オフ（各 `MEMORY.md` に並べない）なら true。 */
  off: boolean;
  /** `MEMORY.md` に並べる行（`indexLine`）の字数。 */
  index_chars: number;
};

/** 種類（フロントマターの `metadata.type`）。 */
export const SHARED_TYPES = ["feedback", "user"] as const;

/** 会議が書く 1 項目（`write_shared_memory`）。 */
export type SharedInput = { name?: unknown; title?: unknown; description?: unknown; type?: unknown; text?: unknown; from_repo?: unknown; from_persona?: unknown };

/** `get_shared_memory` の結果。`text` は前付け（frontmatter）を除いた本文。 */
export type SharedDetail = { name: string; title: string; description: string; type: string | null; text: string };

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
export function indexLine(item: { name: string; title: string; description: string }): string {
  const flat = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();
  const title = flat(item.title).replace(/\[/g, "［").replace(/\]/g, "］") || item.name;
  const description = flat(item.description);
  return `- [${title}](../${SHARED_DIR}/${item.name}.md)${description ? ` — ${description}` : ""}`;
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
    "---",
    "",
    item.text.trim(),
  ];
  return `${lines.join("\n")}\n`;
}

function optionalText(value: unknown, key: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new DenError("invalid", `${key} は文字列です`);
  return value.trim() || null;
}

/**
 * `MEMORY.md` の内容 `text` の共有のメモリの行を `items` にそろえる。今ある行は同じ場所で書き換え、`items` にない項目の行と、同じ項目の 2 行目からは消す。
 * まだない項目の行は末尾に足す（`items` の順）。ほかの行には手を付けない。消した行の数を項目の名前ごとに返す。
 */
export function alignIndex(text: string, items: ReadonlyArray<{ name: string; title: string; description: string }>): { text: string; removed: Map<string, number> } {
  const wanted = new Map(items.map((item) => [item.name, indexLine(item)]));
  const placed = new Set<string>();
  const removed = new Map<string, number>();
  const lines = text === "" ? [] : text.split("\n");
  // 末尾の改行で分けた空の行は、足す行の後ろに戻す
  const trailing = lines.length > 0 && lines[lines.length - 1] === "";
  if (trailing) lines.pop();
  const out: string[] = [];
  for (const line of lines) {
    const name = SHARED_LINE.exec(line)?.[1];
    if (name === undefined) {
      out.push(line);
      continue;
    }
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

/** 共有のメモリ。`root` はメモリの置き場所（`memoryRoot` の返すもの）。書き込みは 1 つずつ順に走らせる。 */
export class SharedMemory {
  readonly root: string;
  private chain: Promise<unknown> = Promise.resolve();
  /** オン・オフのファイル（設定のディレクトリの直下の `memory.switch`）。 */
  private readonly switches: SwitchFile;

  /** `switchFile` はオン・オフのファイルのパス（`switchPath(<設定のディレクトリ>, "memory")`）。 */
  constructor(root: string, switchFile: string) {
    this.root = root;
    this.switches = new SwitchFile(switchFile);
  }

  /** 項目の一覧（作った時刻の新しい順、同じなら名前の順）。ディレクトリがなければ空。 */
  async list(): Promise<{ items: SharedItem[] }> {
    const items = await this.items();
    items.sort((a, b) => b.created_at - a.created_at || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { items };
  }

  /** 項目 `name` の内容。ないか名前の形でなければ `not_found`・`invalid`。 */
  async get(name: unknown): Promise<SharedDetail> {
    const file = this.fileOf(name);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
    const { fields, metadata, body } = parseFrontmatter(text);
    return { name: name as string, title: fields.title || (name as string), description: fields.description ?? "", type: metadata.type || null, text: body };
  }

  /** 項目 `name` のファイルと、各リポジトリの `MEMORY.md` のその行を消す。オン・オフの行も消す（後で同じ名前で足した項目をオフにしない）。消した行の数を返す。 */
  async delete(name: unknown): Promise<{ name: string; lines_removed: number }> {
    const file = this.fileOf(name);
    return this.serial(async () => {
      try {
        await rm(file);
      } catch {
        throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
      }
      const removed = await this.alignAll();
      try {
        await this.switches.set(name as string, null);
      } catch (error) {
        console.error(`memory: 共有のメモリ ${name as string} のオン・オフの行を消せません:`, error);
      }
      return { name: name as string, lines_removed: removed.get(name as string) ?? 0 };
    });
  }

  /**
   * 項目 `name` をオフ（`off` が true）・オンにする（`set_shared_memory_off`）。ファイルは残し、`memory.switch` に `off <名前>` の行を書く・消してから、各 `MEMORY.md` の行をそろえる。
   * ない項目は `not_found`。`full` は、オフの項目をオンにしたときに、オンの項目の数がメモリの容量 `capacity` に達していたら true（den が容量を 1 上げる。#985）。
   */
  async setOff(name: unknown, off: unknown, capacity: number | null = null): Promise<{ name: string; off: boolean; full: boolean }> {
    const file = this.fileOf(name);
    if (typeof off !== "boolean") throw new DenError("invalid", "off は true か false です");
    return this.serial(async () => {
      if (!(await isFile(file))) throw new DenError("not_found", `共有のメモリ ${name as string} はありません`);
      let full = false;
      if (!off && capacity !== null) {
        const items = await this.items();
        full = items.some((item) => item.name === name && item.off) && onItems(items).length >= capacity;
      }
      // 既定はオンなので、オンに戻すときは行を消す
      await this.switches.set(name as string, off ? "off" : null);
      await this.alignAll();
      return { name: name as string, off, full };
    });
  }

  /**
   * 会議で項目を 1 つ書く（`write_shared_memory`）。ファイルをフロントマターごと書き、各 `MEMORY.md` の行をそろえる。
   * 今ある項目は書き換え（作った時刻と、付けなかった元は残す）、ない項目は足す。足すときに、オンの項目の数がメモリの容量 `capacity` に達していれば `conflict`。
   * オフの項目は書き換えない（`conflict`）。`created` は足したなら true、`on` は書いた後のオンの項目の数。
   */
  async write(input: SharedInput, capacity: number, now: number): Promise<{ name: string; created: boolean; on: number; capacity: number }> {
    const file = this.fileOf(input.name);
    const name = input.name as string;
    if (typeof input.title !== "string" || !input.title.trim()) throw new DenError("invalid", "title は空でない文字列です");
    if (typeof input.description !== "string") throw new DenError("invalid", "description は文字列です");
    if (typeof input.type !== "string" || !(SHARED_TYPES as readonly string[]).includes(input.type)) throw new DenError("invalid", `type は ${SHARED_TYPES.join("・")} のどれかです`);
    if (typeof input.text !== "string") throw new DenError("invalid", "text は文字列です");
    const fromRepo = optionalText(input.from_repo, "from_repo");
    const fromPersona = optionalText(input.from_persona, "from_persona");
    const { title, description, type, text } = input as { title: string; description: string; type: string; text: string };
    return this.serial(async () => {
      const items = await this.items();
      const had = items.find((item) => item.name === name);
      if (had?.off) throw new DenError("conflict", `共有のメモリ ${name} はオフです。オフの項目は書き換えません`);
      const on = onItems(items).length;
      if (!had && on >= capacity) {
        throw new DenError("conflict", `メモリの容量（${capacity}）に達しています（オンの項目 ${on}）。足す代わりに消す項目を remove_memory で消してから、足してください`);
      }
      const before = had ? parseFrontmatter((await readOptional(file)) ?? "").metadata : {};
      await mkdir(sharedDirOf(this.root), { recursive: true, mode: 0o700 });
      const body = sharedFileText({
        name,
        title: title.trim(),
        description: description.trim(),
        type,
        created_at: had?.created_at ?? now,
        updated_at: now,
        from_repo: fromRepo ?? (before.from_repo || null),
        from_persona: fromPersona ?? (before.from_persona || null),
        text,
      });
      await writeAtomic(file, body, 0o600);
      await this.alignAll();
      return { name, created: !had, on: had ? on : on + 1, capacity };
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
      try {
        await this.alignDir(dir, onItems(await this.items()));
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

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** オフの項目の名前を読む。なければ空。ほかの読めない失敗は投げる（オフの項目を並べてしまわないよう、そろえない）。 */
  private async readOff(): Promise<Set<string>> {
    return new Set(offNames(parseSwitch((await readOptional(this.switches.path)) ?? "")));
  }

  private async items(): Promise<SharedItem[]> {
    const dir = sharedDirOf(this.root);
    if (!(await isDir(dir))) return [];
    const offNames = await this.readOff();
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
        off: offNames.has(name),
        index_chars: charsOf(indexLine({ name, title, description })),
      });
    }
    return items;
  }

  /** 直下の、短縮名の形のディレクトリ（リポジトリのメモリの場所）の `MEMORY.md` をそろえ、消した行の数を項目の名前ごとに足し合わせて返す。 */
  private async alignAll(): Promise<Map<string, number>> {
    const total = new Map<string, number>();
    if (!(await isDir(this.root))) return total;
    const items = onItems(await this.items());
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
  private async alignDir(dir: string, items: SharedItem[]): Promise<Map<string, number>> {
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

/** 各 `MEMORY.md` に並べる項目（オフでないもの）。 */
function onItems(items: SharedItem[]): SharedItem[] {
  return items.filter((item) => !item.off);
}
