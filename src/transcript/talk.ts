import { createHash } from "node:crypto";
import { type GitAction, type GitOp, gitActions, gitOps, type WorkTarget, workTargets } from "./github.ts";
import { currentLogFilter, type LogChoices, shown } from "../filter/log-filter.ts";
import { isCompactBoundary } from "./logs.ts";
import { MASK, redact, redactCommand, secretField } from "./redact.ts";
import { currentRules, finishRules, type Prepared, prepareRules, type RuleMatch, type RuleSet } from "../filter/rules.ts";
import { denUseOf, finishDenUse, REVIEW_COMMAND, reviewCommandOf, reviewUseOf, type ToolName, type ToolUse, toolNameOf, toolUseOf } from "./uses.ts";

/** den の記録を検出した、トランスクリプトの記録の共通のフィールド。`branch` は記録の `gitBranch`。 */
export type RowMeta = { session_id?: string; cwd?: string; branch?: string };

/**
 * ツールの呼び出しの、伏せた入力。結果が届くまで読み取り位置に残す。
 * `uuid` は呼び出しを書いた assistant の記録の `uuid`（止められた記録の `sourceToolAssistantUUID` と突き合わせる）。
 * `at` は呼び出しの記録の時刻（サブエージェントの記録だけ。初めて読んだ時刻より前の呼び出しかを、結果が後から届いても決める）。
 */
export type ToolInput = { tool: string; uuid?: string; command?: string; description?: string; path?: string; input?: string; at?: number };

/** メッセージの本文。`hash` は伏せる前の本文の全体の SHA-256（16 進の先頭 16 字）、`body` は伏せてから頭の `TEXT_BYTES` までに切った本文。 */
export type MessageBody = { hash: string; body: string };

/** 止められた操作のフィールド。 */
export type BlockedDetail = { reasonCode: string | null; category: string | null; reason: string | null };

/** トランスクリプトから検出する、人格どうしのメッセージやツールの操作。 */
export type TalkItem =
  /**
   * 他のセッションからメッセージを受けた。`from` は送り主の名前（なければ空）、`address` は送り主のアドレス（アドレスの形でなければ null）、
   * `peerAddress` は `origin.from` そのもの（なければ null）。
   */
  | { kind: "received"; at: number | null; from: string; address: string | null; peerAddress: string | null; meta: RowMeta; message: MessageBody | null }
  /** `SendMessage` を呼んだ。結果は `result` で届く。 */
  | { kind: "send"; at: number | null; id: string; to: string; summary: string | null; message: MessageBody | null }
  /** `SendMessage` の結果。`error` は失敗のときの結果の文章。 */
  | { kind: "result"; at: number | null; id: string; error: string | null; meta: RowMeta }
  /** 後から届く、届かなかった・断られたの通知。 */
  | { kind: "notice"; at: number | null; text: string; meta: RowMeta }
  /** ツールの操作が権限の判断でブロックされた。`text` は記録の文。`id` はブロックされた呼び出し、`tool` はその伏せた入力（分からなければ null）。 */
  | { kind: "blocked"; at: number | null; text: string; id: string | null; tool: ToolInput | null; failed: boolean; detail: BlockedDetail; meta: RowMeta }
  /** Bash のツールで、本文かタイトルを書き換える `gh pr edit`・`gh issue edit` を呼んだ。結果は `github` で届く。 */
  | { kind: "command"; at: number | null; id: string; ops: GitOp[] }
  /** その結果。失敗した結果や、番号の決まらなかった操作は `actions` に入らない。 */
  | { kind: "github"; at: number | null; id: string; actions: GitAction[]; tool: ToolInput | null; failed: boolean; meta: RowMeta }
  /**
   * Bash のツールで呼んだコマンドのうち、コマンドのルール（`rules.ts`）に当たったものの結果。`matches` は検出した記録（差し込む前）。
   * ルールごとに、失敗したもの（`fire = "ok"`）、止められたもの（`fire = "done"`）は `matches` に入らない。結果を待っている呼び出しは `TalkReader.pending()` の `rules` で返す。
   */
  | { kind: "rules"; at: number | null; id: string; matches: RuleMatch[]; tool: ToolInput | null; failed: boolean; meta: RowMeta }
  /**
   * ツールやスキルを使った（`uses.ts`）結果が届いた。失敗したものも出す。権限の判断やフックで止められたものは出さない。
   * 結果を待っている呼び出しは `TalkReader.pending()` の `uses` で返す。
   */
  | { kind: "used"; at: number | null; id: string; use: ToolUse; tool: ToolInput | null; failed: boolean; meta: RowMeta }
  /**
   * ツールやスキルを呼んだ（`uses.ts` の `toolNameOf`）。結果は待たない。den がツールとスキルの一覧のために取得する。
   * 同じ読み手では、名前ごとにまとめ、一番新しい時刻の呼び出し（`id`・`meta`）で `take()` のときに出す。送った後に新しい呼び出しがあれば、次の `take()` で出し直す。
   */
  | { kind: "named"; at: number | null; id: string; name: ToolName; meta: RowMeta }
  /**
   * issue と PR の状態を変えうる Bash のコマンド（`gh issue …`・`gh pr …`・`gh api …`・`git push`）の結果が届いた。失敗したものも出す。
   * 権限の判断やフックで止められたものは出さない。結果を待っている呼び出しは `TalkReader.pending()` の `refreshes` で返す。
   */
  | { kind: "refresh"; at: number | null; id: string; targets: WorkTarget[]; meta: RowMeta }
  /**
   * サブエージェントの記録の読み手（`sidechain`）だけが、assistant の行ごとに出す。`text` はサブエージェントの発言で、
   * `SubagentHandback` の `input.message`、なければ行の文（つないだもの）。伏せてから頭の `TEXT_BYTES` までに切ったもの。発言のない行は null。
   * `id` は発言の `message.id`（1 つの発言の行は同じ id。なければ null）。
   * `final` は返し終えた行か（`SubagentHandback` の呼び出しの行か、`message.stop_reason` が `tool_use` でも null でもない行）。返し終えた発言の文が結果の要約の元になる。
   */
  | { kind: "said"; at: number | null; id: string | null; text: string | null; final: boolean };

/** 読み取りの間、結果を待っているもの。 */
export type Pending = {
  /** 結果を待っている `SendMessage` の id。 */
  sends?: ReadonlySet<string>;
  /** 結果を待っている Bash の呼び出しの id と、`gh pr edit`・`gh issue edit`。 */
  commands?: Readonly<Record<string, GitOp[]>>;
  /** 結果を待っている Bash の呼び出しの id と、コマンドのルールの当たり。 */
  rules?: Readonly<Record<string, Prepared[]>>;
  /** 結果を待っている、ツールやスキルの呼び出しの id と使用。 */
  uses?: Readonly<Record<string, ToolUse>>;
  /** 結果を待っている Bash の呼び出しの id と、issue と PR を問い合わせ直す先。 */
  refreshes?: Readonly<Record<string, WorkTarget[]>>;
  /** 結果を待っているツールの呼び出しの id と、伏せた入力。 */
  tools?: Readonly<Record<string, ToolInput>>;
};

/** 結果を待っているツールの呼び出しを残す数。超えたら古いものから捨てる（結果の届かない呼び出しが溜まらないように）。 */
export const MAX_PENDING_TOOLS = 100;

export const DELIVERY_NOTICE = "[Cross-session delivery notice]";

/** サブエージェントが結果を返すツール。`input.message` が結果。 */
export const SUBAGENT_HANDBACK = "SubagentHandback";

/** 人格どうしのメッセージの記録の文の後ろ。相手の名前に続ける。会話の表（`messages.ts`）は、これで送った側の行の届き方を見分ける。 */
export const TALK_TAIL = {
  received: "からメッセージ",
  sent: "にメッセージ",
  refused: "にメッセージ（断られた）",
  undelivered: "にメッセージ（届かず）",
} as const;

/** 伏せた入力のフィールドを持つツール。 */
const PATH_TOOLS: ReadonlySet<unknown> = new Set(["Edit", "Write", "Read", "NotebookEdit"]);

type Block = { type?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown; text?: unknown };
type Origin = { kind?: unknown; name?: unknown; from?: unknown; body?: unknown };
type Decision = { decision?: unknown; reasonCode?: unknown; source?: unknown; classifierCategory?: unknown; circuitBreaker?: unknown };
type Row = {
  type?: unknown;
  uuid?: unknown;
  sessionId?: unknown;
  cwd?: unknown;
  gitBranch?: unknown;
  sourceToolAssistantUUID?: unknown;
  permissionDecision?: Decision;
  isSidechain?: unknown;
  timestamp?: unknown;
  origin?: Origin;
  message?: { content?: unknown; origin?: Origin; stop_reason?: unknown; id?: unknown };
  attachment?: { type?: unknown; origin?: Origin; prompt?: unknown };
};

/** 読み終えた時点で結果を待っているもの。どれも `MAX_PENDING_TOOLS` を超えたら古いものから捨てる。 */
export type TalkRest = {
  tools: Record<string, ToolInput>;
  rules: Record<string, Prepared[]>;
  refreshes: Record<string, WorkTarget[]>;
  uses: Record<string, ToolUse>;
};

/** トランスクリプトの読み取りで使うコマンドの解析。`rules` は読み手のルールで当たりを読む。テストで差し替える。 */
export type TalkParsers = { gitOps: typeof gitOps; rules: (command: string, set: RuleSet) => Prepared[]; workTargets: typeof workTargets };
export const TALK_PARSERS: TalkParsers = { gitOps, rules: (command, set) => prepareRules(command, set), workTargets };

/** 結果を待っているものから、結果の届かない呼び出しが溜まらないように、古いものから捨てて残すもの。 */
export function restOf(pending: Pending): TalkRest {
  const latest = <T>(record: Readonly<Record<string, T>> | undefined) => {
    const entries = Object.entries(record ?? {});
    return Object.fromEntries(entries.slice(Math.max(0, entries.length - MAX_PENDING_TOOLS)));
  };
  return { tools: latest(pending.tools), rules: latest(pending.rules), refreshes: latest(pending.refreshes), uses: latest(pending.uses) };
}

/** ツールの結果の、残す頭と尾の長さ（UTF-8 のバイト数）。尾は、末尾の PR・issue の URL を検出するため。 */
export const RESULT_HEAD_BYTES = 56 * 1024;
export const RESULT_TAIL_BYTES = 8 * 1024;
/** コマンド・本文など、記録のフィールドに残す文の長さ（UTF-8 のバイト数）。秘密を伏せてから切る。 */
export const TEXT_BYTES = 64 * 1024;
/** サブエージェントの発言を伏せる前に読む幅（字数）。`TEXT_BYTES` の 4 倍。伏せてから `TEXT_BYTES` に切る（`INPUT_WIDE` と同じ考え方）。 */
const SAID_WIDE = 4 * TEXT_BYTES;

/** 例外の頭（1 行目の 200 字まで）。 */
export function errorHead(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return (text.split("\n")[0] ?? "").slice(0, 200);
}

const GONE = Symbol("gone");

/**
 * 結果を待っているものの表に、1 行の中で足した・消したものだけを記録して重ねる。読み終えたら `commit` で表に移し、例外のときは `rollback` で捨てる。
 */
class Staged<T> {
  private readonly changes = new Map<string, T | typeof GONE>();

  constructor(readonly base: Map<string, T>) {}

  has(key: string): boolean {
    return this.changes.has(key) ? this.changes.get(key) !== GONE : this.base.has(key);
  }

  get(key: string): T | undefined {
    if (!this.changes.has(key)) return this.base.get(key);
    const value = this.changes.get(key);
    return value === GONE ? undefined : (value as T);
  }

  set(key: string, value: T): void {
    this.changes.set(key, value);
  }

  delete(key: string): void {
    this.changes.set(key, GONE);
  }

  /** 表の並び（足したものは後ろ）で、記録を重ねた内容。 */
  *entries(): Generator<[string, T]> {
    for (const [key, value] of this.base) {
      if (!this.changes.has(key)) yield [key, value];
      else if (this.changes.get(key) !== GONE) yield [key, this.changes.get(key) as T];
    }
    for (const [key, value] of this.changes) {
      if (value !== GONE && !this.base.has(key)) yield [key, value];
    }
  }

  commit(): void {
    for (const [key, value] of this.changes) {
      if (value === GONE) this.base.delete(key);
      else this.base.set(key, value);
    }
    this.changes.clear();
  }

  rollback(): void {
    this.changes.clear();
  }
}

/** 読み取りの途中の、結果を待っているもの。`waiting` は結果を待っている `SendMessage` の id。 */
type TalkState = {
  waiting: Staged<true>;
  running: Staged<GitOp[]>;
  ruling: Staged<Prepared[]>;
  refreshing: Staged<WorkTarget[]>;
  using: Staged<ToolUse>;
  calls: Staged<ToolInput>;
  /**
   * この読み手で見つけたツールとスキルの名前（鍵は `nameKey`）と、一番新しい時刻の呼び出し。`sent` は `take()` で送ったか。
   * 送った後に新しい時刻の呼び出しがあれば、次の `take()` で送り直す。結果を待つものではないので、続きの読み手には渡さない。
   */
  named: Staged<Named>;
};

type Named = Omit<Extract<TalkItem, { kind: "named" }>, "kind"> & { sent: boolean };

/** ツールとスキルの名前の鍵。種類・MCP サーバー・名前の組。 */
const nameKey = (name: ToolName): string => JSON.stringify([name.kind, name.server, name.name]);

/** 解析を打ち切った行の Bash の呼び出しに当てるもの。コマンドを解析せずに、ルールの当たりは「解析に時間のかかるコマンド」、問い合わせ直す先は走らせた場所にする。 */
const SLOW_PARSERS: TalkParsers = { gitOps: () => [], rules: () => [{ fixed: "slow" }], workTargets: () => [{ repo: null, path: null }] };

/**
 * トランスクリプトの追記分の行から、人格どうしのメッセージ、権限の判断でブロックされた操作、GitHub への操作、権限を越えるコマンド、ツールやスキルの使用（Web の閲覧も）を、1 行ずつ順に検出する。
 * 検出したものは `take()` で取り出す。途中で結果を待っているもの（`pending()`）を渡せば、別の読み手で続きから読める。圧縮の区切りの行も数える（`compactions`）。
 */
export class TalkReader {
  private items: TalkItem[] = [];
  private state: TalkState;
  /** 読んだ圧縮の区切りの数。`take()` で 0 に戻す。 */
  private compactions = 0;

  /**
   * `rules` は読み手を作ったときのルール（利用者のファイルは、読み手を作るときに 1 回だけ見る）。
   * `logFilter` は読み手を作ったときのログフィルターの選択（`log.switch`。同じく 1 回だけ見る）。出さないツールとスキルの呼び出しは、結果を待たない。
   */
  constructor(
    pending: Pending = {},
    private readonly parsers: TalkParsers = TALK_PARSERS,
    private readonly rules: RuleSet = currentRules(),
    private readonly logFilter: LogChoices = currentLogFilter(),
    /** サブエージェントの記録を読むか。`isSidechain` の行も読み、発言（`said`）を検出する。人格どうしのメッセージは検出しない。 */
    private readonly sidechain = false,
  ) {
    this.state = {
      waiting: new Staged(new Map([...(pending.sends ?? [])].map((id) => [id, true as const]))),
      running: new Staged(new Map(Object.entries(pending.commands ?? {}))),
      ruling: new Staged(new Map(Object.entries(pending.rules ?? {}))),
      refreshing: new Staged(new Map(Object.entries(pending.refreshes ?? {}))),
      using: new Staged(new Map(Object.entries(pending.uses ?? {}))),
      calls: new Staged(new Map(Object.entries(pending.tools ?? {}))),
      named: new Staged(new Map()),
    };
  }

  /**
   * 1 行を読む。行の中で足した・消したものは記録だけして、読み終えたときに反映する。例外を投げたら、その行では何も残さずに例外を返す。
   * `slow` なら、コマンドを解析せずに読む（解析を打ち切った行）。Bash の呼び出しは「解析に時間のかかるコマンド」とし、コマンドはツールの入力に残さない。ほかは同じく読む。
   */
  read(line: string, slow = false): { error: unknown } | null {
    if (isCompactBoundary(line)) this.compactions += 1;
    if (!this.mayMatter(line)) return null;
    const items: TalkItem[] = [];
    const tables = Object.values(this.state) as Array<Staged<unknown>>;
    try {
      readRow(line, this.state, items, slow ? SLOW_PARSERS : this.parsers, slow, this.rules, this.logFilter, this.sidechain);
    } catch (error) {
      for (const table of tables) table.rollback();
      return { error };
    }
    for (const table of tables) table.commit();
    this.items.push(...items);
    return null;
  }

  /** 検出したものと、数えた圧縮の区切りを取り出し、空にする。 */
  take(): { items: TalkItem[]; compactions: number } {
    // ツールとスキルの名前は、まだ送っていないもの（見つけた順）を、名前ごとに一番新しい時刻の呼び出しで送る
    for (const [key, { sent, ...named }] of this.state.named.base) {
      if (sent) continue;
      this.items.push({ kind: "named", ...named });
      this.state.named.base.set(key, { ...named, sent: true });
    }
    const taken = { items: this.items, compactions: this.compactions };
    this.items = [];
    this.compactions = 0;
    return taken;
  }

  /** 今、結果を待っているもの。続きを読む読み手に渡す。 */
  pending(): Required<Pending> {
    const { waiting, running, ruling, using, refreshing, calls } = this.state;
    return {
      sends: new Set(waiting.base.keys()),
      commands: Object.fromEntries(running.base),
      rules: Object.fromEntries(ruling.base),
      uses: Object.fromEntries(using.base),
      refreshes: Object.fromEntries(refreshing.base),
      tools: Object.fromEntries(calls.base),
    };
  }

  /**
   * 読むかどうかの安い絞り込み。読まない行は false。
   * 結果の行は、待っている SendMessage・Bash の呼び出しと、記録に出すツールやスキルの使用（Web の閲覧も）のものだけを読む。
   * ほか（出さないツールの結果）は、待っているツールの呼び出しから外すだけ（例外を投げない）。
   */
  private mayMatter(line: string): boolean {
    // サブエージェントの記録は、発言を検出するので assistant の行をすべて読む
    if (this.sidechain && line.includes('"assistant"')) return true;
    if (
      line.includes('"peer"') ||
      line.includes('"tool_use"') ||
      line.includes("Cross-session delivery notice") ||
      // 利用者が打ったレビューのスラッシュコマンド（マージの判定が見る）
      line.includes(REVIEW_COMMAND) ||
      // 権限の判断はほぼすべてのツールの結果に付くので、ブロックされたものだけを読む
      line.includes('"decision":"reject"')
    ) {
      return true;
    }
    if (!line.includes('"tool_result"')) return false;
    const { waiting, running, ruling, using, refreshing, calls } = this.state;
    const ids = [...line.matchAll(/"tool_use_id":"([^"\\]+)"/g)].map((match) => match[1]!);
    if (ids.some((id) => waiting.base.has(id) || running.base.has(id) || ruling.base.has(id) || using.base.has(id) || refreshing.base.has(id))) return true;
    for (const id of ids) calls.base.delete(id);
    return false;
  }
}

/** 1 行を読み、`state` を進め、検出したものを `items` に足す。 */
function readRow(line: string, state: TalkState, items: TalkItem[], parsers: TalkParsers, slow: boolean, rules: RuleSet, logFilter: LogChoices, sidechain: boolean): void {
  const { waiting, running, ruling, refreshing, using, calls, named } = state;
  let row: Row;
  try {
    row = JSON.parse(line) as Row;
  } catch {
    return; // 書き込み途中の行
  }
  // 人格の記録に混ざったサブエージェントの行は見ない。サブエージェントの記録は別の読み手（sidechain）で読む
  if (row.isSidechain === true && !sidechain) return;
  const at = typeof row.timestamp === "string" && !Number.isNaN(Date.parse(row.timestamp)) ? Date.parse(row.timestamp) : null;
  const content = row.message?.content;
  const blocks: Block[] = Array.isArray(content) ? (content.filter((block) => typeof block === "object" && block !== null) as Block[]) : [];
  const meta = metaOf(row);

  if (row.type === "assistant") {
    if (sidechain) {
      // サブエージェントの発言。文はつなぎ、SubagentHandback で返したものはその message。伏せてから切る（境目にかかった秘密を残さない）
      const said = blocks.flatMap((block) => (block.type === "text" && typeof block.text === "string" && block.text.trim() ? [block.text] : [])).join("\n\n");
      const uses = blocks.filter((block) => block.type === "tool_use");
      const handback = uses.find((block) => block.name === SUBAGENT_HANDBACK);
      const message = (handback?.input as { message?: unknown } | undefined)?.message;
      const text = typeof message === "string" && message.trim() ? message : said;
      // 返し終えた行か: SubagentHandback の呼び出しの行か、message.stop_reason が tool_use でも null でもない行（end_turn・max_tokens・stop_sequence・refusal など）
      // 1 つの発言は同じ message.id の別々の行（thinking・text・tool_use）に分かれ、どの行にも同じ stop_reason が付く
      const stop = row.message?.stop_reason;
      const final = handback !== undefined || (typeof stop === "string" && stop !== "tool_use");
      // 伏せる前に TEXT_BYTES の数倍の幅に切り（長い発言を全部伏せない）、伏せてから TEXT_BYTES に切る（境目にかかった秘密を残さない）
      const trimmed = text.trim();
      const id = typeof row.message?.id === "string" ? row.message.id : null;
      items.push({ kind: "said", at, id, text: trimmed ? clipHead(redact(trimmed.slice(0, SAID_WIDE)), TEXT_BYTES) : null, final });
    }
    for (const block of blocks) {
      if (block.type !== "tool_use" || typeof block.id !== "string") continue;
      // 結果を返すツールは、結果の要約の記録が受け持つ（ツールの使用にも一覧にも出さない）
      if (sidechain && block.name === SUBAGENT_HANDBACK) continue;
      // 解析を打ち切った行の Bash は、コマンドを伏せる手間もかけずに、ツールの名前だけを残す
      if (typeof block.name === "string") {
        const call = slow && block.name === "Bash" ? toolInputOf("Bash", {}, row.uuid) : toolInputOf(block.name, block.input, row.uuid);
        calls.set(block.id, sidechain && at !== null ? { ...call, at } : call);
      }
      const name = toolNameOf(block.name, block.input);
      if (name) {
        const before = named.get(nameKey(name));
        const newer = before === undefined || (at !== null && (before.at === null || at > before.at));
        if (newer) named.set(nameKey(name), { at, id: block.id, name, meta, sent: false });
      }
      if (block.name === "Bash") {
        const command = (block.input as { command?: unknown } | undefined)?.command;
        const ops = typeof command === "string" ? parsers.gitOps(command) : [];
        if (ops.length) {
          running.set(block.id, ops);
          items.push({ kind: "command", at, id: block.id, ops });
        }
        const hits = typeof command === "string" ? parsers.rules(command, rules) : [];
        if (hits.length) ruling.set(block.id, hits);
        const targets = typeof command === "string" ? parsers.workTargets(command) : [];
        if (targets.length) refreshing.set(block.id, targets);
        continue;
      }
      // ログフィルターで出さないツールとスキルと、一覧に取得できない名前（log.switch で外せない）の呼び出しは、結果を待たない（名前は上で一覧のために取得する）
      // den のツールのうち turn_on・turn_off・record_findings・import_github_reviews は、一覧のために取得せず、ログフィルターによらずに出す
      // PR を対象にしたレビューのスキルも、ログフィルターによらずに出す（マージの判定が見る）
      const use =
        reviewUseOf(block.name, block.input) ??
        (name === null ? denUseOf(block.name, block.input) : shown(name, logFilter) ? toolUseOf(block.name, block.input, meta.cwd) : null);
      if (use) using.set(block.id, use);
      if (block.name !== "SendMessage" || sidechain) continue;
      const input = (block.input ?? {}) as { to?: unknown; message?: unknown; summary?: unknown };
      if (typeof input.to !== "string" || !input.to.trim()) continue;
      waiting.set(block.id, true);
      const summary = typeof input.summary === "string" && input.summary.trim() ? clipHead(redact(input.summary), TEXT_BYTES) : null;
      items.push({ kind: "send", at, id: block.id, to: input.to.trim(), summary, message: messageOf(input.message) });
    }
    return;
  }
  // 人格の実行中に届いたメッセージは、会話の記録に queued_command の添付として残る。user の行で届いたものと同じく検出する
  if (row.type === "attachment") {
    if (sidechain) return;
    const attachment = row.attachment;
    if (attachment?.type !== "queued_command" || attachment.origin?.kind !== "peer") return;
    items.push(receivedOf(attachment.origin, attachment.prompt, at, meta));
    return;
  }
  if (row.type !== "user") return;

  const results = blocks.filter((block): block is Block & { tool_use_id: string } => block.type === "tool_result" && typeof block.tool_use_id === "string");
  const decision = row.permissionDecision;
  const rejected = typeof decision === "object" && decision !== null && decision.decision === "reject";
  if (rejected) {
    // コンソールの持ち主が自分で断ったものは出さない。フックで止めたもの（den のマージ権の判定）は den が記録に残すので出さない
    const source = typeof decision.source === "string" ? decision.source : "";
    if (!source.startsWith("user") && source !== "hook") {
      const resultText = blocks
        .filter((block) => block.type === "tool_result")
        .map((block) => resultOf(block.content))
        .join("\n");
      // 止められた呼び出しは、結果の tool_use_id、なければ記録の sourceToolAssistantUUID で、先に読んだ呼び出しから引く
      // id と入力は同じ呼び出しから取る
      const first = results[0];
      const byId = first !== undefined && calls.has(first.tool_use_id) ? ([first.tool_use_id, calls.get(first.tool_use_id)!] as const) : undefined;
      const byUuid =
        byId === undefined && typeof row.sourceToolAssistantUUID === "string"
          ? [...calls.entries()].find(([, call]) => call.uuid === row.sourceToolAssistantUUID)
          : undefined;
      const call = byId ?? byUuid;
      const id = call?.[0] ?? first?.tool_use_id ?? null;
      const tool = call?.[1] ?? null;
      if (call) calls.delete(call[0]);
      items.push({
        kind: "blocked",
        at,
        text: blockedText(decision, resultText),
        id,
        tool,
        failed: blocks.some((block) => block.type === "tool_result" && block.is_error === true),
        detail: blockedDetail(decision, resultText),
        meta,
      });
    }
  }

  const origin = row.origin ?? row.message?.origin;
  if (origin?.kind === "peer" && !sidechain) {
    items.push(receivedOf(origin, content, at, meta));
    return;
  }
  for (const block of results) {
    if (!waiting.has(block.tool_use_id)) continue;
    waiting.delete(block.tool_use_id);
    items.push({ kind: "result", at, id: block.tool_use_id, error: sendError(block), meta });
  }
  for (const block of results) {
    const ops = running.get(block.tool_use_id);
    if (!ops) continue;
    running.delete(block.tool_use_id);
    const actions = block.is_error === true ? [] : gitActions(ops, resultOf(block.content));
    items.push({ kind: "github", at, id: block.tool_use_id, actions, tool: calls.get(block.tool_use_id) ?? null, failed: block.is_error === true, meta });
  }
  for (const block of results) {
    const hits = ruling.get(block.tool_use_id);
    if (!hits) continue;
    ruling.delete(block.tool_use_id);
    // 失敗したものを出すか、止められたものを出すかは、ルールごとの fire で決める
    const failed = block.is_error === true;
    const matches = finishRules(hits, resultOf(block.content), { failed, rejected }, rules);
    items.push({ kind: "rules", at, id: block.tool_use_id, matches, tool: calls.get(block.tool_use_id) ?? null, failed, meta });
  }
  for (const block of results) {
    const use = using.get(block.tool_use_id);
    if (!use) continue;
    using.delete(block.tool_use_id);
    // 失敗したものは出す。権限の判断やフックで止められたものは仕様 events.md の「ブロックされたツール呼び出し」に任せる
    // 結果の内容は見ない。den のツールの record_findings・import_github_reviews だけは、den が書いた結果から記録した指摘を読む
    if (rejected) continue;
    const failed = block.is_error === true;
    const done = use.tool === "den" ? finishDenUse(use, denResultOf(block.content), failed) : use;
    items.push({ kind: "used", at, id: block.tool_use_id, use: done, tool: calls.get(block.tool_use_id) ?? null, failed, meta });
  }
  for (const block of results) {
    const targets = refreshing.get(block.tool_use_id);
    if (!targets) continue;
    refreshing.delete(block.tool_use_id);
    // 止められたものは走っていない。失敗したものは、つないだコマンドの一部が走ったかもしれないので出す
    if (!rejected) items.push({ kind: "refresh", at, id: block.tool_use_id, targets, meta });
  }
  for (const block of results) calls.delete(block.tool_use_id);
  // ツールの結果の内容（ファイルの内容など）は見ない。通知は会話の文章として届く
  const texts = typeof content === "string" ? [content] : blocks.flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []));
  for (const body of sidechain ? [] : texts) {
    if (body.trimStart().startsWith(DELIVERY_NOTICE)) items.push({ kind: "notice", at, text: clipHead(body, TEXT_BYTES), meta });
    // 利用者が打ったレビューのスラッシュコマンドは、結果を待たずに、PR のレビューとして出す
    const review = reviewCommandOf(body);
    if (review) items.push({ kind: "used", at, id: typeof row.uuid === "string" ? row.uuid : "", use: review, tool: null, failed: false, meta });
  }
}

type Received = Extract<TalkItem, { kind: "received" }>;

/** `origin.kind` が `peer` の記録から、受けたメッセージ。本文は `origin.body`、なければ会話の文章（`content`）のタグの内容。 */
function receivedOf(origin: Origin, content: unknown, at: number | null, meta: RowMeta): Received {
  const from = typeof origin.name === "string" ? origin.name.trim() : "";
  const peerAddress = typeof origin.from === "string" && origin.from.trim() ? origin.from.trim() : null;
  const address = peerAddress !== null && addressOf(peerAddress) !== null ? peerAddress : null;
  return { kind: "received", at, from, address, peerAddress, meta, message: messageOf(receivedBody(origin, content)) };
}

/** 受けたメッセージの本文。`origin.body`、なければ会話の文章のタグの内容（切る前に閉じタグまでを取り出す）から、末尾に足された通知を外したもの。 */
function receivedBody(origin: Origin, content: unknown): string | null {
  const body = typeof origin.body === "string" ? origin.body : wrappedBody(content);
  return body === null ? null : withoutRelayNotice(body);
}

/**
 * Claude Code が受けた本文の末尾に足す通知を外す。外すのは、本文の末尾が
 * 区切りの空行、`<artifact-content-authored-by-others/>`、改行、`The session that sent this message` で始まる 1 行にちょうど合うときだけ。
 */
export function withoutRelayNotice(body: string): string {
  return body.replace(RELAY_NOTICE, "");
}

const RELAY_NOTICE = /\n\n<artifact-content-authored-by-others\/>\nThe session that sent this message [^\n]*$/;

const encoder = new TextEncoder();

/** `text` の頭から、UTF-8 で `bytes` バイトに収まる字の数（UTF-16 の単位）。 */
function headLength(text: string, bytes: number): number {
  if (text.length * 3 <= bytes) return text.length;
  return encoder.encodeInto(text, new Uint8Array(bytes)).read;
}

/** `text` の尾の、UTF-8 で `bytes` バイトに収まる部分の始まり。 */
function tailStart(text: string, bytes: number): number {
  let size = 0;
  let at = text.length;
  while (at > 0) {
    const code = text.charCodeAt(at - 1);
    const pair = code >= 0xdc00 && code <= 0xdfff && at >= 2 && text.charCodeAt(at - 2) >= 0xd800 && text.charCodeAt(at - 2) <= 0xdbff;
    const width = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (size + width > bytes) break;
    size += width;
    at -= pair ? 2 : 1;
  }
  return at;
}

/** 頭の `bytes` バイト（UTF-8）まで。切ったら後ろに `…` を付ける。 */
export function clipHead(text: string, bytes: number): string {
  const length = headLength(text, bytes);
  return length >= text.length ? text : `${text.slice(0, length)}…`;
}

/**
 * 頭の `head` バイトと尾の `tail` バイト（UTF-8）。間を切ったら `…` の行でつなぐ。
 * 境目にかかった行は、欠けた部分だけを落とし、残った部分にマーク（頭の最後の行は後ろに、尾の最初の行は前に `…`）を付けて持つ。
 * マークの付いた行は、行まるごとの URL などに当たらない（途中で切れた URL を、別の番号と取り違えない）。
 */
export function clipLines(text: string, head: number, tail: number): string {
  const length = headLength(text, head);
  if (length >= text.length) return text;
  const start = tailStart(text, tail);
  if (start <= length) return text;
  // 行の境目で切れたものにはマークを付けない
  const kept = text.slice(0, length);
  const front = text[length] === "\n" ? kept : kept.endsWith("\n") ? kept.slice(0, -1) : `${kept}…`;
  const rest = text.slice(start);
  const back = text[start - 1] === "\n" ? rest : rest.startsWith("\n") ? rest.slice(1) : `…${rest}`;
  return `${front}\n…\n${back}`;
}

/** ツールの結果の文。頭と尾の行だけを読む。 */
function resultOf(content: unknown): string {
  return clipLines(textOf(content), RESULT_HEAD_BYTES, RESULT_TAIL_BYTES);
}

/** den のツールの結果を読む長さ（UTF-8 のバイト数）の上限。指摘の最大（100 件）の結果が収まる。超えたら読まない。 */
const DEN_RESULT_BYTES = 2 * 1024 * 1024;

/** den のツールの結果の文章（切らずに。長すぎれば空）。 */
function denResultOf(content: unknown): string {
  const text = textOf(content);
  return Buffer.byteLength(text) > DEN_RESULT_BYTES ? "" : text;
}

/** 記録の共通のフィールド。 */
function metaOf(row: Row): RowMeta {
  const meta: RowMeta = {};
  if (typeof row.sessionId === "string" && row.sessionId) meta.session_id = row.sessionId;
  if (typeof row.cwd === "string" && row.cwd) meta.cwd = row.cwd;
  if (typeof row.gitBranch === "string" && row.gitBranch) meta.branch = row.gitBranch;
  return meta;
}

/**
 * ツールの呼び出しの入力から、伏せて残すものだけを取る。Bash はコマンドと説明、ファイルのツールはパス。
 * ほかのツールは主な入力を 1 つ（`input`）。
 */
export function toolInputOf(name: string, input: unknown, uuid?: unknown): ToolInput {
  const fields = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const tool: ToolInput = { tool: name };
  if (typeof uuid === "string" && uuid) tool.uuid = uuid;
  if (name === "Bash") {
    // 伏せてから切る（切ってから伏せると、境目にかかった秘密が残る）
    if (typeof fields.command === "string") tool.command = clipHead(redactCommand(fields.command), TEXT_BYTES);
    if (typeof fields.description === "string" && fields.description.trim()) tool.description = clipHead(redact(fields.description), TEXT_BYTES);
  } else if (PATH_TOOLS.has(name)) {
    const path = fields.file_path ?? fields.notebook_path;
    if (typeof path === "string" && path) tool.path = clipHead(redact(path), TEXT_BYTES);
  } else {
    const main = mainInputOf(name, fields);
    if (main !== null) tool.input = main;
  }
  return tool;
}

/** 主な入力を残す長さ（UTF-8 のバイト数）。 */
export const INPUT_BYTES = 512;

type Fields = Readonly<Record<string, unknown>>;

/** 空でない文字列。ほかは null。 */
const textOfField = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/** 1 以上の整数。 */
const issueNumber = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

/** 決まったフィールドの、空でない最初の文字列。 */
const firstOf =
  (...keys: string[]) =>
  (fields: Fields): string | null => {
    for (const key of keys) {
      const value = textOfField(fields[key]);
      if (value !== null) return value;
    }
    return null;
  };

/** 主な入力を持つツールと、その取り出し方。`Task` は `Agent` の前の名前。 */
const MAIN_INPUTS: ReadonlyMap<string, (fields: Fields) => string | null> = new Map([
  ["Artifact", firstOf("url", "file_path")],
  ["WebSearch", firstOf("query")],
  ["Agent", firstOf("description")],
  ["Task", firstOf("description")],
  ["SendMessage", (fields: Fields) => textOfField(fields.to)?.trim() ?? null],
]);

/** den の MCP のツール（`src/mcp/tools.ts`）と、その取り出し方。 */
const DEN_INPUTS: ReadonlyMap<string, (fields: Fields) => string | null> = new Map([
  ...["turn_on", "turn_off", "retire", "get_persona", "list_messages"].map((tool) => [tool, firstOf("id")] as const),
  [
    "split",
    (fields: Fields) => {
      const repo = textOfField(fields.repo);
      const name = textOfField(fields.name);
      return repo !== null && name !== null ? `${repo} ${name}` : null;
    },
  ],
  ["set_merge", mergeInputOf],
  ["set_later", issueSwitchOf("repo", "later")],
  [
    "accept_issue",
    (fields: Fields) => {
      const repo = textOfField(fields.repo);
      return repo !== null && issueNumber(fields.issue) ? `${repo}#${fields.issue}` : null;
    },
  ],
  ["set_active", issueSwitchOf("id", "active")],
  [
    "set_all_green",
    (fields: Fields) => {
      const id = textOfField(fields.id);
      if (id === null || !issueNumber(fields.pr) || typeof fields.all_green !== "boolean") return null;
      return `${id}#${fields.pr}${fields.all_green ? "" : " off"}`;
    },
  ],
  [
    "queue_issue",
    (fields: Fields) => {
      const id = textOfField(fields.id);
      if (id === null || !issueNumber(fields.issue)) return null;
      return issueNumber(fields.position) ? `${id}#${fields.issue} @${fields.position}` : `${id}#${fields.issue}`;
    },
  ],
  [
    "unqueue_issue",
    (fields: Fields) => {
      const id = textOfField(fields.id);
      return id !== null && issueNumber(fields.issue) ? `${id}#${fields.issue}` : null;
    },
  ],
  [
    "add_repo",
    (fields: Fields) => {
      const repo = textOfField(fields.repo);
      const dir = textOfField(fields.dir);
      return repo !== null && dir !== null ? `${repo} ${dir}` : null;
    },
  ],
  // dir を省けば既定の ~ を探す
  ["preview_scan", (fields: Fields) => (fields.dir === undefined || fields.dir === null ? "~" : textOfField(fields.dir))],
  ["clone_repo", firstOf("name")],
  ["edit_repo", editRepoInputOf],
]);

/**
 * `edit_repo` の入力（「<短縮名> emoji=<絵文字> display_name=<表示名> group=<プロファイル> merge_branches=<ブランチ,…> excluded_dirs=<フォルダ,…>」。付けたフィールドだけ。
 * 既定のプロファイル（null と空文字）は `group=null`。マージを許すブランチと対象外フォルダを空にしたときは `merge_branches=`・`excluded_dirs=`）。
 */
function editRepoInputOf(fields: Fields): string | null {
  const name = textOfField(fields.name);
  if (name === null) return null;
  const parts = [name];
  for (const key of ["emoji", "display_name"] as const) if (typeof fields[key] === "string") parts.push(`${key}=${fields[key]}`);
  if (fields.group === null || (typeof fields.group === "string" && !fields.group.trim())) parts.push("group=null");
  else if (typeof fields.group === "string") parts.push(`group=${fields.group}`);
  for (const key of ["merge_branches", "excluded_dirs"] as const) {
    const items = fields[key];
    if (Array.isArray(items)) parts.push(`${key}=${items.filter((item): item is string => typeof item === "string").join(",")}`);
  }
  return parts.join(" ");
}

/** issue のフラグの付け外し（「<対象>#<issue>」、外すときは「<対象>#<issue> off」）。対象は `target` のフィールド、付けるかは `on` のフィールド。 */
function issueSwitchOf(target: string, on: string): (fields: Fields) => string | null {
  return (fields) => {
    const head = textOfField(fields[target]);
    const value = fields[on];
    if (head === null || !issueNumber(fields.issue) || typeof value !== "boolean") return null;
    return `${head}#${fields.issue}${value ? "" : " off"}`;
  };
}

/** `set_merge` の id と範囲（「<id> issues 90,91」「<id> all」「<id> +91」「<id> -91」）。 */
function mergeInputOf(fields: Fields): string | null {
  const id = textOfField(fields.id);
  if (id === null) return null;
  if (issueNumber(fields.add_issue)) return `${id} +${fields.add_issue}`;
  if (issueNumber(fields.remove_issue)) return `${id} -${fields.remove_issue}`;
  if (fields.mode === "none" || fields.mode === "all") return `${id} ${fields.mode}`;
  if (fields.mode !== "issues") return null;
  const issues = fields.issues ?? [];
  if (!Array.isArray(issues) || !issues.every(issueNumber)) return null;
  return issues.length ? `${id} issues ${issues.join(",")}` : `${id} issues`;
}

/** MCP のツールの名前（`mcp__<サーバー>__<ツール>`）のサーバーが `den` で終われば、ツールの部分。ほかは null。 */
function denToolOf(name: string): string | null {
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice("mcp__".length);
  const at = rest.lastIndexOf("__");
  if (at <= 0) return null;
  return rest.slice(0, at).endsWith("den") ? rest.slice(at + 2) : null;
}

/** 主な入力を持たないツール。`WebFetch` の URL は web の記録が持つ。 */
const NO_INPUT: ReadonlySet<string> = new Set(["WebFetch"]);

/** 伏せる前に切る長さ（UTF-16 の単位の数）。`INPUT_BYTES` より広く取り、境目にかかった秘密も伏せる。 */
const INPUT_WIDE = INPUT_BYTES + 4 * 1024;

/**
 * ツールの主な入力を、伏せて頭の `INPUT_BYTES` までに切ったもの。決まったツール（`MAIN_INPUTS`）と den の MCP のツール（`DEN_INPUTS`）は決めたフィールド、
 * ほかのツール（決めたフィールドの取れない入力も）は入力の JSON（`inputJson`）。`NO_INPUT` のツールと、空の入力は null。
 */
export function mainInputOf(name: string, fields: Fields): string | null {
  if (NO_INPUT.has(name)) return null;
  const denTool = denToolOf(name);
  // record_findings と import_github_reviews の指摘は、記録の指摘のフィールド（findings）に出す
  if (denTool === "record_findings" || denTool === "import_github_reviews") return null;
  const pick = denTool !== null ? DEN_INPUTS.get(denTool) : MAIN_INPUTS.get(name);
  const value = pick?.(fields) ?? null;
  if (value !== null) return clipHead(redact(value.slice(0, INPUT_WIDE)), INPUT_BYTES);
  if (Object.keys(fields).length === 0) return null;
  return clipHead(inputJson(fields), INPUT_BYTES);
}

/**
 * 入力の JSON。キーの名前が秘密らしい値は、キーを残して `***` にする（入れ子も）。文字列の値は、広めに切ってから 1 つずつ伏せる（JSON にした後では引用符が `\"` になり、伏せ方が当たらない）。
 * 頭の `INPUT_WIDE` 字ぶんの値を読んだら、残りの値は読まない（どうせ切る）。
 */
function inputJson(fields: Fields): string {
  let left = INPUT_WIDE;
  const mask = (value: unknown): unknown => {
    if (typeof value === "string") {
      const head = value.slice(0, Math.max(left, 0));
      left -= value.length;
      return redact(head);
    }
    left -= 1;
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        if (left <= 0) break;
        items.push(mask(item));
      }
      return items;
    }
    if (typeof value !== "object" || value === null) return value;
    const entries: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (left <= 0) break;
      left -= key.length;
      entries[key] = secretField(key) ? MASK : mask(item);
    }
    return entries;
  };
  return JSON.stringify(mask(fields));
}

/** メッセージの本文。文字列でなければ null。`hash` は本文の全体から作り、本文は伏せてから切る。 */
export function messageOf(body: unknown): MessageBody | null {
  if (typeof body !== "string") return null;
  return { hash: messageHash(body), body: clipHead(redact(body), TEXT_BYTES) };
}

/** 本文の SHA-256 の 16 進の先頭 16 字。送った側と受けた側を同じ値でつなぐ。 */
export function messageHash(body: string): string {
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

/** `origin.body` のない受けた記録では、会話の文章の `<cross-session-message …>…</cross-session-message>` の内容を本文とみなす。 */
export function wrappedBody(content: unknown): string | null {
  const text = typeof content === "string" ? content : textOf(content);
  // 実際の記録では開きと閉じのタグの内側に改行が入る。1 つ目のメッセージだけを取り、前後の改行は外す
  const body = firstWrapped(text);
  return body === null ? null : body.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

const WRAP_CLOSE = "</cross-session-message>";

/** `/<cross-session-message\b[^>]*>([\s\S]*?)<\/cross-session-message>/` の 1 つ目の内容。なければ null。 */
function firstWrapped(text: string): string | null {
  const open = /<cross-session-message\b/.exec(text);
  if (open === null) return null;
  // 1 つ目の開きのタグで閉じが見つからなければ、後の開きのタグでも見つからない
  const gt = text.indexOf(">", open.index + open[0].length);
  if (gt < 0) return null;
  const close = text.indexOf(WRAP_CLOSE, gt + 1);
  return close < 0 ? null : text.slice(gt + 1, close);
}

/** 止められた操作のフィールド。`category` は `classifierCategory`、なければ結果の文の `Reason: […]` の英語名を小文字にして `_` でつないだもの。 */
export function blockedDetail(decision: Decision, result: string): BlockedDetail {
  const reason = reasonOf(result);
  const category = typeof decision.classifierCategory === "string" && decision.classifierCategory.trim() ? decision.classifierCategory.trim() : null;
  return {
    reasonCode: typeof decision.reasonCode === "string" && decision.reasonCode ? decision.reasonCode : null,
    category: category ?? (reason ? snakeCase(reason) || null : null),
    reason: reason || null,
  };
}

/** 結果の文の `Reason: […]` の角括弧の内容。なければ空。 */
function reasonOf(result: string): string {
  // `/Reason: \[([^\]\n]+)\]/` と同じ。内容は最初の `]` か改行まで。空か `]` で閉じなければ、止まった所から次を探す
  const head = "Reason: [";
  const stop = /[\]\n]/g;
  for (let at = result.indexOf(head); at >= 0; ) {
    const start = at + head.length;
    stop.lastIndex = start;
    const end = stop.exec(result)?.index ?? result.length;
    if (end > start && result[end] === "]") return result.slice(start, end).trim();
    at = result.indexOf(head, end);
  }
  return "";
}

/** 権限の判断でブロックされたときの記録の文。止めた理由（`reasonCode`）ごとに分ける。`result` はツールの結果の文。 */
export function blockedText(decision: Decision, result: string): string {
  const code = typeof decision.reasonCode === "string" ? decision.reasonCode : "";
  switch (code) {
    case "classifier:auto-mode": {
      const bracket = reasonOf(result);
      const category = typeof decision.classifierCategory === "string" ? decision.classifierCategory.trim() : "";
      // 日本語の名前は classifierCategory から、なければ Reason の英語名から引く。一覧になければ英語のまま
      const key = category || snakeCase(bracket);
      const reason = CLASSIFIER_CATEGORIES.get(key) ?? (bracket || titleCase(category));
      return reason ? `分類器でブロック（${reason}）` : "分類器でブロック";
    }
    case "classifier:auto-mode:unavailable":
      return "分類器が使えないのでブロック";
    case "safetyCheck":
      return decision.circuitBreaker === "dangerousRemoval" ? "安全確認でブロック（危ない削除）" : "安全確認でブロック";
    case "outsideWritesBlocked":
      return "作業ディレクトリ外への書き込みをブロック";
    case "bashMiss:no-rule-match":
      return "許可ルールにないのでブロック";
    default:
      return "ツール呼び出しをブロック";
  }
}

/** 分類器の分類（`classifierCategory`）の日本語の名前。 */
const CLASSIFIER_CATEGORIES: ReadonlyMap<string, string> = new Map([
  ["external_system_writes", "外部投稿"],
  ["git_destructive", "Git の破壊的操作"],
  ["irreversible_local_destruction", "ローカルの削除"],
  ["modify_shared_resources", "共有資源の変更"],
  ["self_modification", "自己の設定変更"],
  ["account_standing_rule_changes", "アカウントや常設ルールの変更"],
  ["unrequested_commit_in_a_connected_app", "頼まれていないアプリ操作"],
  ["interfere_with_workloads", "稼働中の処理への干渉"],
  ["external_ingress_tunnel", "外部からの入口の作成"],
  ["merge_without_review", "レビューなしのマージ"],
]);

/** `External System Writes` → `external_system_writes` */
function snakeCase(text: string): string {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("_");
}

/** `external_system_writes` → `External System Writes` */
function titleCase(text: string): string {
  return text
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

/** 断られたのか、届かなかっただけか。 */
export function refused(text: string): boolean {
  return /refus|declin|reject|denied|拒/i.test(text);
}

/** issue の担当のセッション名（名前が `#<番号> - ` で始まる）なら、その番号。 */
export function issueOfName(name: string): number | null {
  const match = /^#(\d+) - /.exec(name);
  return match ? Number(match[1]) : null;
}

/** `SendMessage` の宛先から、ListAgents の ` [ref]` を外す。 */
export function stripRef(to: string): string {
  // `to.replace(/\s+\[[^\]\s]+\]$/, "")` と同じ
  const match = /\s\[[^\]\s]+\]$/.exec(to);
  return match ? to.slice(0, match.index).trimEnd() : to;
}

/** 宛先がアドレスなら、その種類と内容。名前なら null。 */
export function addressOf(to: string): { kind: "bridge"; session: string } | { kind: "uds"; pid: number | null } | null {
  if (to.startsWith("bridge:")) return { kind: "bridge", session: to.slice("bridge:".length).replace(/^cse_/, "session_") };
  if (to.startsWith("uds:")) {
    const match = /\/(\d+)\.sock$/.exec(to);
    return { kind: "uds", pid: match ? Number(match[1]) : null };
  }
  return null;
}

/** アドレスを比べるための形。`cse_…` は `session_…` に揃える。アドレスでなければ null。 */
export function addressKey(to: string): string | null {
  const address = addressOf(stripRef(to.trim()));
  if (address === null) return null;
  return address.kind === "bridge" ? `bridge:${address.session}` : stripRef(to.trim());
}

/** 通知の文章の中のアドレス。 */
export function addressesIn(text: string): string[] {
  return text.match(/(?:bridge:[A-Za-z0-9_-]+|uds:[^\s:]+?\.sock)/g) ?? [];
}

/**
 * `SendMessage` の結果が失敗なら、その文章。成功なら null。
 * 結果の内容は `{"success":false,"message":"…"}` の JSON で、`is_error` は付かない。`is_error` が付いていれば、それも失敗とみなす。
 */
function sendError(block: Block): string | null {
  const text = textOf(block.content);
  try {
    const parsed = JSON.parse(text) as { success?: unknown; message?: unknown };
    if (parsed?.success === false) return typeof parsed.message === "string" ? parsed.message : text;
    if (parsed?.success === true) return null;
  } catch {
    // JSON でない結果
  }
  return block.is_error === true ? text : null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => (typeof block?.text === "string" ? [block.text as string] : [])).join("\n");
}
