/**
 * 人格のセッションのサブエージェントの記録（#811）。Claude Code は、セッションのトランスクリプト `<セッション>.jsonl` の横の
 * `<セッション>/subagents/` に、サブエージェントごとの記録 `agent-<id>.jsonl` と、頼んだときの様子 `agent-<id>.meta.json` を置く。
 * スキルを別のエージェントで動かしたものは、横に `agent-<id>.forked-skill.json`（`skillName`）も置く。
 * Agent で頼んだもの・スキルのもの・Workflow のもの・サブエージェントが頼んだものを区別せず、`subagents/` の下を深さ `MAX_DEPTH` まで探して読む。
 */

import { readdir, stat } from "node:fs/promises";
import { word } from "./uses.ts";

/** `subagents/` の下を探す深さ（`subagents/` の直下が 1）。 */
export const MAX_DEPTH = 4;
/** 1 つのセッションで読むサブエージェントの記録の数の上限。 */
export const MAX_SUBAGENT_FILES = 500;
/** 読む meta.json・forked-skill.json の大きさの上限（バイト）。 */
const META_BYTES = 64 * 1024;

/** サブエージェントの記録のファイル。`key` は `subagents/` からの相対パス（読み取り位置の鍵）、`id` は `agent-<id>.jsonl` の `<id>`。 */
export type SubagentFile = { key: string; id: string; path: string };

/**
 * サブエージェントの様子。`name` はスキルの名前（forked-skill.json の `skillName`）か種類（meta.json の `agentType`）、
 * `description` は頼んだときの説明（文に出す語と同じく整え、伏せ、100 字で切ったもの）。分からなければ null。
 */
export type SubagentMeta = { name: string | null; description: string | null };

/** ファイルの大きさと更新時刻（ミリ秒）。なければ null。 */
export async function fileStamp(path: string): Promise<{ size: number; mtime: number } | null> {
  try {
    const found = await stat(path);
    return { size: found.size, mtime: found.mtimeMs };
  } catch {
    return null;
  }
}

/** meta.json と forked-skill.json の大きさと更新時刻をつないだマーク。どちらかが変われば変わる（ないものは `-`）。 */
export async function subagentMetaStamp(file: SubagentFile): Promise<string> {
  const base = file.path.replace(/\.jsonl$/, "");
  const stamps = await Promise.all([fileStamp(`${base}.meta.json`), fileStamp(`${base}.forked-skill.json`)]);
  return stamps.map((found) => (found ? `${found.size}:${found.mtime}` : "-")).join(" ");
}

/** セッションのトランスクリプトのパスから、サブエージェントの記録を置くディレクトリ。 */
export function subagentsDir(transcript: string): string {
  return `${transcript.replace(/\.jsonl$/, "")}/subagents`;
}

const AGENT_FILE = /^agent-([A-Za-z0-9_.-]{1,200})\.jsonl$/;

/**
 * サブエージェントの記録のファイルを、相対パスの順に返す。`subagents/` がなければ空。
 * `subagents/` を読めなければ（`ENOENT` のほか。EMFILE など）null（なくなった記録と取り違えない）。
 * 入れ子のディレクトリを読めなければ、その相対パスの頭（`workflows/run1/`）を `failed` に入れ、ほかは読み続ける。どちらも `log` にディレクトリと code を渡す（間隔は呼ぶ側が空ける）。
 * `truncated` は上限（`MAX_SUBAGENT_FILES`）で一覧から外したものがあるか。`list` はディレクトリの読み方（テストで差し替える）。
 */
export async function subagentFiles(
  transcript: string,
  list: (dir: string) => Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>> = (dir) => readdir(dir, { withFileTypes: true }),
  log: (dir: string, code: string) => void = () => undefined,
): Promise<{ files: SubagentFile[]; truncated: boolean; failed: string[] } | null> {
  const root = subagentsDir(transcript);
  const found: SubagentFile[] = [];
  const failed: string[] = [];
  let truncated = false;
  let rootFailed = false;
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
    try {
      entries = await list(dir);
    } catch (error) {
      // ないディレクトリ（消えた途中のものも）は空として扱う
      const code = (error as { code?: unknown }).code;
      if (code === "ENOENT") return;
      log(dir, String(code ?? error));
      if (prefix === "") rootFailed = true;
      else failed.push(prefix);
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const key = `${prefix}${entry.name}`;
      const match = entry.isFile() ? AGENT_FILE.exec(entry.name) : null;
      if (match) {
        if (found.length >= MAX_SUBAGENT_FILES) truncated = true;
        else found.push({ key, id: match[1]!, path: `${dir}/${entry.name}` });
      } else if (entry.isDirectory() && depth < MAX_DEPTH) await walk(`${dir}/${entry.name}`, `${key}/`, depth + 1);
    }
  };
  await walk(root, "", 1);
  return rootFailed ? null : { files: found, truncated, failed };
}

/** JSON のファイルをオブジェクトとして読む。ない・大きすぎる・読めない・オブジェクトでなければ null。 */
async function readObject(path: string): Promise<Record<string, unknown> | null> {
  try {
    const file = Bun.file(path);
    if (!(await file.exists()) || file.size > META_BYTES) return null;
    const value: unknown = JSON.parse(await file.text());
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** サブエージェントの記録の横の meta.json と forked-skill.json から、様子を読む。読めなければ分からないものとして返す。 */
export async function subagentMeta(file: SubagentFile): Promise<SubagentMeta> {
  const base = file.path.replace(/\.jsonl$/, "");
  const [meta, skill] = await Promise.all([readObject(`${base}.meta.json`), readObject(`${base}.forked-skill.json`)]);
  return metaOf(meta, skill);
}

/** meta.json と forked-skill.json の内容から、様子を作る。スキルの名前は forked-skill.json の `skillName` だけから読む。 */
export function metaOf(meta: Record<string, unknown> | null, skill: Record<string, unknown> | null): SubagentMeta {
  return { name: word(skill?.skillName) ?? word(meta?.agentType), description: word(meta?.description) };
}
