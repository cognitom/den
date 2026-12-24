/**
 * 記録を SQLite（`~/.local/state/den/den.db`）の表 `events` に持つ。
 * `seq` は den 全体の通し番号。人格ごとに見ると飛ぶ。
 * 記録の階層（`scope`）は、人格（`persona` が人格の id）・リポジトリ（`persona` が null で、`repo` がリポジトリの `owner/repo`）・全体（`persona` も `repo` も null）。
 * 人格どうしのメッセージは、本文を持つ全体の記録（`talk`。メッセージの記録）を 1 通 1 件にし、送った・受けた・届かず・断られたは、
 * その人格の記録（事実の記録。本文を持たず、`message` にメッセージの記録の `seq`）にする。
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { eventRefs, type IssueRef, type RefSource } from "../transcript/links.ts";
import { markOf, type Store, type TranscriptMark } from "./store.ts";
import { errorHead } from "../transcript/talk.ts";
import type { RecordedFinding, ToolName } from "../transcript/uses.ts";

/** 送った側と受けた側の突き合わせで、受けた時刻が送った時刻より遅くてよい長さ（相手の長いターンの後に受けることがある）。 */
export const MATCH_LATE = 60 * 60_000;
/** 送った側と受けた側の突き合わせで、受けた時刻が送った時刻より早くてよい長さ（時刻は別々のトランスクリプトから取るので、わずかに逆になることがある）。 */
export const MATCH_EARLY = 5_000;
/** 送り主の分からない側を突き合わせるとき、後から届く通知を送ったメッセージに付けるときに許す時刻の差。 */
export const MATCH_WINDOW = 10 * 60_000;

/** 送った側の事実の記録の文の結び（`talk.ts` の `TALK_TAIL`）。 */
const REFUSED_TAIL = "にメッセージ（断られた）";
const UNDELIVERED_TAIL = "にメッセージ（届かず）";

/** メッセージの届き方。`sent` は送ったが、受けた側がまだ見えない（den の外へ送ったものも）。 */
export type TalkStatus = "delivered" | "undelivered" | "refused" | "sent";

/** 送った側の事実の記録の文から決める届き方。断られた・届かず、ほかは `sent`。 */
export function tailStatus(text: string): TalkStatus {
  if (text.endsWith(REFUSED_TAIL)) return "refused";
  if (text.endsWith(UNDELIVERED_TAIL)) return "undelivered";
  return "sent";
}

/** 事実の記録 `alias` が、届かなかった・断られたものか（SQL）。 */
export const failedSql = (alias: string) => `(${alias}.direction = 'sent' AND (${alias}.text LIKE '%${UNDELIVERED_TAIL}' OR ${alias}.text LIKE '%${REFUSED_TAIL}'))`;

/** メッセージの記録の見出し。 */
const TALK_MESSAGE_TEXT = "メッセージ";

/** 記録の種類。 */
export type EventKind = "den" | "merge" | "talk" | "blocked" | "github" | "pr" | "web" | "command" | "tool" | "slip";

/**
 * 見出しのほかに持つフィールド（#148）。トランスクリプトから取得する記録にだけ付ける。
 * 共通のフィールド（`session_id`〜`branch`）、ツールのフィールド（`tool`〜`failed`）、止められた操作のフィールド（`reason_code`〜`reason`）、人格どうしのメッセージのフィールド（`direction`〜`body`）。
 * `command`・`description`・`path`・`input`・`summary`・`body` は伏せたもの（`redact.ts`）。
 */
export type EventDetail = {
  session_id?: string;
  tool_use_id?: string;
  cwd?: string;
  branch?: string;
  tool?: string;
  command?: string;
  description?: string;
  path?: string;
  /** ツールの結果が失敗なら 1。 */
  failed?: number;
  reason_code?: string;
  category?: string;
  reason?: string;
  direction?: string;
  peer?: string;
  peer_address?: string;
  peer_name?: string;
  msg_hash?: string;
  summary?: string;
  body?: string;
  /** 検出したコマンドのルールの id（`:` を外したもの）。 */
  rule?: string;
  /** ツールの主な入力（`command`・`path` を持たないツール）。 */
  input?: string;
  /** `url` が指す PR・issue のタイトル（`github`・`pr` の記録）。 */
  title?: string;
  /** メッセージの記録の送り主と宛先の人格の id（den の外なら持たない）。 */
  from_persona?: string;
  to_persona?: string;
  /** メッセージの記録の送り主と宛先の名前（記録した側が見た名前。分からなければ持たない）。 */
  from_name?: string;
  to_name?: string;
  /** 事実の記録が指す、メッセージの記録の `seq`。 */
  message?: number;
  /** `record_findings` の記録の、記録した指摘（記号の順。要約は伏せたもの）。指摘なしの回は持たない。表には JSON で持つ。 */
  findings?: RecordedFinding[];
  /** サブエージェントの記録の、サブエージェントの id（記録 `agent-<id>.jsonl` の `<id>`）。人格の記録は持たない。 */
  agent?: string;
  /** サブエージェントの、スキルの名前か種類（分からなければ持たない）。 */
  agent_name?: string;
  /** サブエージェントを頼んだときの説明（伏せたもの。分からなければ持たない）。 */
  agent_description?: string;
  /**
   * コマンドのルールで検出した記録の、`command` のうち検出した単純なコマンドの字の範囲 `[part_from, part_to)`（UTF-16 の位置）。
   * 1 つのコマンドから記録が複数できたとき、コンソールがどの部分がどの記録かを示す。範囲が分からなければ持たない。
   */
  part_from?: number;
  part_to?: number;
};

/** サブエージェントの結果の要約の記録の文。要約は `summary` に持ち、コンソールが「サブエージェントが返した: <要約>」と出す。 */
export const SUBAGENT_RETURNED_TEXT = "サブエージェントが返した";
/** 記録の階層。人格の記録は持たない。 */
export type EventScope = "repo" | "den";

/**
 * メッセージの記録に、読むときに添える要約（`talk_digests`）。`digest` は要約（作るまでは持たない）、`act` は送った側がしていること、
 * `flagged_at` はコンソールから付けたフラグの時刻、`flaggable` はフラグを付けられるか（作り直せる要約がある）。
 */
export type TalkDigestFields = { digest?: string; act?: string; flagged_at?: number; flaggable?: boolean };

/**
 * `get_persona` が返す記録。null の列は持たない。`url` は記録のリンク先（GitHub の issue など）。
 * `scope` はリポジトリの記録なら `repo`、全体の記録なら `den`。人格の記録は持たない。
 */
export type PersonaEvent = { seq: number; at: number; kind: EventKind; text: string; tags: string[]; url?: string; scope?: EventScope } & EventDetail & TalkDigestFields;

/** 書き換え（`event_edits`）でコンソールに送る、記録のフィールドの新しい値。null はフィールドを外す。 */
export type EventPatch = { title?: string; summary?: string; digest?: string | null; act?: string | null; flagged_at?: number | null; flaggable?: boolean };

/** 記録の issue の手がかりと、それを書いた人格（リポジトリと全体の記録は null）。リポジトリのない手がかりは、その人格のリポジトリのもの。 */
export type OwnedRef = IssueRef & { persona: string | null };

/** 記録のブランチと、それを持つ人格（リポジトリの記録は null）と、その記録の時刻。読むときに、そのブランチの PR に解く（#724）。 */
export type OwnedBranch = { persona: string | null; branch: string; at: number };

/** 書き換え 1 つ。`rev` は書き換えのリビジョン。 */
export type EventEdit = { seq: number; rev: number } & EventPatch;

/**
 * 読む記録の範囲。人格の id だけなら、その人格の記録だけ。`{ persona, repo }` なら、その人格の記録に、リポジトリ `repo`（`owner/repo`。null ならなし）の記録と、
 * その人格が送った・受けたメッセージの記録を混ぜる。全体の記録は混ぜない（ホームのタイムライン `across` で見る。#1105）。
 */
export type EventView = string | { persona: string; repo: string | null };

/**
 * リポジトリ 1 つ分の記録の範囲（#1149）。`personas`（メンバーの id）の記録、その人格が送った・受けたメッセージの記録、リポジトリ `repo`（`owner/repo`。null ならなし）の記録、
 * 全体の記録（`denSince` があれば、`at` がそれ以後のもの）。メッセージを指す事実の記録は含めず、届き方（`statusOf`）で見せる。
 */
export type TeamView = { personas: readonly string[]; repo: string | null; denSince: number | null };

/** 記録の階層の持ち主。人格の記録は人格の id、リポジトリの記録は `owner/repo`（小文字）、全体の記録はどちらも null。 */
export type EventOwner = { persona: string | null; repo: string | null };

/** 足す記録。 */
export type NewEvent = { at: number; kind: EventKind; text: string; tags: readonly string[]; url?: string | null } & EventDetail;

/**
 * 記録の絞り込み。`after` はその `seq` より新しいもの、`before` はより古いもの、`untilAt` は `at` がその時刻以前のもの。`oldestFirst` なら古い順に並べる。
 * `atOrder` なら `at` の新しい順（同じ `at` なら `seq` の大きい順）に並べる。`oldestFirst` とは一緒に使わない。
 */
export type EventsRange = { after?: number; before?: number; untilAt?: number; oldestFirst?: boolean; atOrder?: boolean };

/** 人格ごとに覚えておく書き換え（書き足したタイトル）の件数。 */
export const EDIT_LOG_MAX = 500;

/** 記録を残す長さ。 */
export const EVENTS_RETAIN_MS = 90 * 24 * 60 * 60 * 1000;

const DETAIL_COLUMNS = [
  "session_id",
  "tool_use_id",
  "cwd",
  "branch",
  "tool",
  "command",
  "description",
  "path",
  "failed",
  "reason_code",
  "category",
  "reason",
  "direction",
  "peer",
  "peer_address",
  "peer_name",
  "msg_hash",
  "summary",
  "body",
  "rule",
  "input",
  "title",
  "from_persona",
  "to_persona",
  "from_name",
  "to_name",
  "message",
  "findings",
  "agent",
  "agent_name",
  "agent_description",
  "part_from",
  "part_to",
] as const satisfies ReadonlyArray<keyof EventDetail>;

/**
 * 記録の表のフィールド。`scope` は階層（`persona`・`repo`・`den`）。人格の記録は `persona` に人格の id を持ち、
 * リポジトリの記録は `persona` が null で `repo` に `owner/repo` を持ち、全体の記録はどちらも null。
 */
const EVENTS_COLUMNS = `
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT,
  scope TEXT NOT NULL DEFAULT 'persona',
  repo TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  tags TEXT NOT NULL,
  url TEXT,
  session_id TEXT,
  tool_use_id TEXT,
  cwd TEXT,
  branch TEXT,
  tool TEXT,
  command TEXT,
  description TEXT,
  path TEXT,
  failed INTEGER,
  reason_code TEXT,
  category TEXT,
  reason TEXT,
  direction TEXT,
  peer TEXT,
  peer_address TEXT,
  peer_name TEXT,
  msg_hash TEXT,
  summary TEXT,
  body TEXT,
  rule TEXT,
  input TEXT,
  title TEXT,
  from_persona TEXT,
  to_persona TEXT,
  from_name TEXT,
  to_name TEXT,
  message INTEGER,
  findings TEXT,
  agent TEXT,
  agent_name TEXT,
  agent_description TEXT,
  part_from INTEGER,
  part_to INTEGER
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (${EVENTS_COLUMNS});
CREATE TABLE IF NOT EXISTS transcripts (
  persona TEXT PRIMARY KEY,
  mark TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT NOT NULL,
  session_id TEXT NOT NULL,
  url TEXT,
  started_at INTEGER,
  ended_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tools (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  server TEXT,
  found_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tools_name ON tools (kind, ifnull(server, ''), name);
CREATE TABLE IF NOT EXISTS tools_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  created_at INTEGER NOT NULL,
  learned_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_persona_started ON sessions (persona, started_at DESC, seq DESC);
CREATE INDEX IF NOT EXISTS sessions_ended_at ON sessions (ended_at);
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS events_persona_seq ON events (persona, seq);
CREATE INDEX IF NOT EXISTS events_url ON events (lower(url));
CREATE INDEX IF NOT EXISTS events_at ON events (at);
CREATE INDEX IF NOT EXISTS events_persona_at ON events (persona, at, seq);
CREATE INDEX IF NOT EXISTS events_kind_seq ON events (kind, seq);
CREATE INDEX IF NOT EXISTS events_shared ON events (scope, seq) WHERE persona IS NULL;
CREATE INDEX IF NOT EXISTS events_shared_repo ON events (lower(repo), seq) WHERE persona IS NULL AND scope = 'repo';
DROP INDEX IF EXISTS events_den;
CREATE INDEX IF NOT EXISTS events_den_at ON events (at, seq) WHERE persona IS NULL AND scope = 'den' AND kind != 'talk';
CREATE INDEX IF NOT EXISTS events_den_seq ON events (seq) WHERE persona IS NULL AND scope = 'den' AND kind != 'talk';
CREATE INDEX IF NOT EXISTS events_talk_from ON events (from_persona, seq) WHERE persona IS NULL AND kind = 'talk';
CREATE INDEX IF NOT EXISTS events_talk_to ON events (to_persona, seq) WHERE persona IS NULL AND kind = 'talk';
CREATE INDEX IF NOT EXISTS events_talk_from_at ON events (from_persona, at, seq) WHERE persona IS NULL AND kind = 'talk';
CREATE INDEX IF NOT EXISTS events_talk_to_at ON events (to_persona, at, seq) WHERE persona IS NULL AND kind = 'talk';
CREATE INDEX IF NOT EXISTS events_message ON events (message) WHERE message IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_branch ON events (branch, seq) WHERE branch IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_returned ON events (at, seq) WHERE agent IS NOT NULL AND body IS NOT NULL AND summary IS NULL;
`;

/**
 * メッセージの記録の要約（`messages.ts` が作る）。`seq` はメッセージの記録の `seq`。読むときに記録に join する。
 * `digest_fallback` は要約を本文の頭や見出しで代えたか、`pair_key` は同じ 2 人の鍵、`act`・`doer` は要約で決めた値、
 * `flagged_at` はコンソールから付けたフラグ、`flag_redone` は今のフラグで作り直したか、`digest_before` は最初に作り直す前の要約。
 */
const DIGESTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS talk_digests (
  seq INTEGER PRIMARY KEY,
  digest TEXT,
  digest_tries INTEGER NOT NULL DEFAULT 0,
  digest_fallback INTEGER NOT NULL DEFAULT 0,
  pair_key TEXT,
  act TEXT,
  doer TEXT,
  flagged_at INTEGER,
  flag_redone INTEGER NOT NULL DEFAULT 0,
  digest_before TEXT
);
CREATE INDEX IF NOT EXISTS talk_digests_pair ON talk_digests (pair_key, seq);
CREATE INDEX IF NOT EXISTS talk_digests_pending ON talk_digests (seq) WHERE digest IS NULL;
CREATE INDEX IF NOT EXISTS talk_digests_flagged ON talk_digests (flagged_at, seq) WHERE flagged_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS talk_digests_state (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
`;

/** 記録 `e` に join した要約 `d` から、添えるフィールド（`TalkDigestFields`）を引く SELECT の列。 */
const TALK_FIELDS = `d.digest AS digest, d.act AS act, d.flagged_at AS flagged_at,
  CASE WHEN d.seq IS NULL THEN NULL WHEN d.digest IS NOT NULL AND d.digest_fallback = 0 AND trim(COALESCE(e.body, '')) != '' THEN 1 ELSE 0 END AS flaggable`;

/**
 * 記録の issue の手がかり（`links.ts` の `IssueRef`）。記録を足すときに書き、記録を消すときに消す。
 * `repo` は書かれた `owner/repo`（null は人格のリポジトリ）、`pull` は PR と分かっている番号なら 1。
 * `event_refs_state.upto` は、手がかりを取得し終えた記録の `seq` の上限（それ以下の記録は取得済み）。開くたびに、その続きを取得する。
 * 手がかりを書かずに足した記録は上限を動かさないので、次に開いたときに取得する。
 */
const REFS_SCHEMA = `
CREATE TABLE IF NOT EXISTS event_refs (
  seq INTEGER NOT NULL,
  persona TEXT NOT NULL,
  repo TEXT,
  number INTEGER NOT NULL,
  pull INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS event_refs_seq ON event_refs (seq);
CREATE INDEX IF NOT EXISTS event_refs_number ON event_refs (number, seq);
CREATE TABLE IF NOT EXISTS event_refs_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  upto INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_talk_hash ON events (msg_hash, direction) WHERE kind = 'talk';
`;

/** 手がかりを控える前に足した記録から、手がかりを取得し直すときの 1 回の件数。 */
const BACKFILL_BATCH = 1000;

/**
 * 人格の前のセッションの記録（`get_persona` の `sessions`）。セッションが替わるたび（ひと眠り）に、前のセッションを 1 件残す。
 * `url` は bridge のセッション（`https://claude.ai/code/session_…`）で、読めなければ null。`started_at` は始めた時刻で、分からなければ null。`ended_at` は替えた時刻。
 * 表には替えた前のセッションだけを持つ。`get_persona` が先頭に足す、動いていない人格の今のセッションは、`ended_at` が null。
 */
export type PersonaSession = { session_id: string; url: string | null; started_at: number | null; ended_at: number | null };

const INSERT_COLUMNS = ["persona", "scope", "repo", "at", "kind", "text", "tags", "url", ...DETAIL_COLUMNS] as const;

/** 書き換えの持ち主の鍵（人格・リポジトリ・全体）。 */
const editKey = (owner: EventOwner): string => (owner.persona ? `p:${owner.persona}` : owner.repo ? `r:${owner.repo.toLowerCase()}` : "*");

/** メッセージの記録の書き換えの鍵。送り主と宛先の人格ごと。 */
const talkKey = (persona: string): string => `m:${persona}`;

/** 範囲の持ち主の鍵（人格、リポジトリ、その人格のメッセージ）。人格の id だけなら人格の鍵だけ。 */
const viewKeys = (view: EventView): string[] =>
  typeof view === "string"
    ? [editKey({ persona: view, repo: null })]
    : [editKey({ persona: view.persona, repo: null }), ...(view.repo ? [editKey({ persona: null, repo: view.repo })] : []), talkKey(view.persona)];

/**
 * 範囲を階層ごとの条件に分けたもの（人格、その人格が送ったメッセージ、受けたメッセージ、リポジトリ）。
 * それぞれが索引（`events_persona_*`・`events_talk_from`・`events_talk_to`・`events_shared_repo`）に当たる。
 * 混ぜた並びは、階層ごとに引いて UNION ALL でつなぐ（OR でつなぐと索引を使えず、表を全部なめる）。
 * 受けたメッセージは、自分あてに送ったもの（送ったメッセージに入る）と、届かなかった・断られたものを除く。
 */
function viewParts(view: EventView): { parts: ViewPart[]; params: Record<string, string | number> } {
  if (typeof view === "string") return { parts: [{ where: "persona = $persona" }], params: { persona: view } };
  const parts: ViewPart[] = [
    { where: "persona = $persona" },
    { where: "persona IS NULL AND kind = 'talk' AND from_persona = $persona" },
    {
      where: `persona IS NULL AND kind = 'talk' AND to_persona = $persona AND from_persona IS NOT $persona
       AND NOT EXISTS (SELECT 1 FROM events f WHERE f.message = events.seq AND ${failedSql("f")})`,
    },
  ];
  const params: Record<string, string | number> = { persona: view.persona };
  if (view.repo) {
    parts.push({ where: "persona IS NULL AND scope = 'repo' AND lower(repo) = $scopeRepo" });
    params.scopeRepo = view.repo.toLowerCase();
  }
  return { parts, params };
}

/** 範囲の 1 つの階層の条件。 */
type ViewPart = { where: string };

/**
 * `Events.list` の問い合わせ。階層ごとに、絞り込みと並びと件数を付けて引き（それぞれ索引に当たる）、UNION ALL でつないで並べ直す。
 */
function listQuery(
  view: EventView,
  { after, before, untilAt, oldestFirst = false, atOrder = false }: EventsRange,
  limit: number,
): { sql: string; params: Record<string, string | number> } {
  const { parts, params: scoped } = viewParts(view);
  const where: string[] = [];
  const params: Record<string, string | number> = { ...scoped, limit };
  if (after !== undefined) {
    where.push("seq > $after");
    params.after = after;
  }
  if (before !== undefined) {
    where.push("seq < $before");
    params.before = before;
  }
  if (untilAt !== undefined) {
    where.push("at <= $untilAt");
    params.untilAt = untilAt;
  }
  const order = atOrder ? "at DESC, seq DESC" : `seq ${oldestFirst ? "ASC" : "DESC"}`;
  const outerOrder = atOrder ? "e.at DESC, e.seq DESC" : `e.seq ${oldestFirst ? "ASC" : "DESC"}`;
  const select = (part: ViewPart) => `SELECT * FROM events WHERE ${[part.where, ...where].join(" AND ")} ORDER BY ${order} LIMIT $limit`;
  const inner = parts.length === 1 ? select(parts[0]!) : parts.map((part) => `SELECT * FROM (${select(part)})`).join(" UNION ALL ");
  // 要約は、絞って並べた後に join する
  return { sql: `SELECT e.*, ${TALK_FIELDS} FROM (${inner}) e LEFT JOIN talk_digests d ON d.seq = e.seq ORDER BY ${outerOrder} LIMIT $limit`, params };
}

/** 範囲 `view` の書き換えの持ち主の鍵（メンバーとそのメッセージ、リポジトリ、全体）。 */
const teamKeys = (view: TeamView): string[] => [
  ...view.personas.flatMap((persona) => [editKey({ persona, repo: null }), talkKey(persona)]),
  ...(view.repo ? [editKey({ persona: null, repo: view.repo })] : []),
  editKey({ persona: null, repo: null }),
];

/**
 * `Events.team` の問い合わせ。メンバーと階層ごとに索引（`seq` の順）で引き、その並びを SQLite が混ぜながら `limit` 件まで読む。
 * 先に `seq` だけを決め、残りの列と要約は返す分だけ読む（メンバーの数だけ本文を読まない）。
 * 二人ともメンバーのメッセージは、送ったほうと受けたほうの両方で引き、UNION が 1 件にする。条件で片方を除くと、
 * メンバーどうしでだけ話す人格の受けたメッセージを、索引の端まで読み飛ばすことになる。
 */
function teamQuery(
  view: TeamView,
  denSeq: number | null,
  { after, before }: Pick<EventsRange, "after" | "before">,
  limit: number,
): { sql: string; params: Record<string, string | number> } {
  const params: Record<string, string | number> = { limit };
  const range: string[] = [];
  if (after !== undefined) {
    range.push("seq > $after");
    params.after = after;
  }
  if (before !== undefined) {
    range.push("seq < $before");
    params.before = before;
  }
  const parts: Array<{ index: string; where: string }> = [];
  view.personas.forEach((persona, i) => {
    params[`p${i}`] = persona;
    parts.push(
      { index: "events_persona_seq", where: `persona = $p${i} AND NOT (kind = 'talk' AND message IS NOT NULL)` },
      { index: "events_talk_from", where: `persona IS NULL AND kind = 'talk' AND from_persona = $p${i}` },
      { index: "events_talk_to", where: `persona IS NULL AND kind = 'talk' AND to_persona = $p${i}` },
    );
  });
  if (view.repo) {
    parts.push({ index: "events_shared_repo", where: "persona IS NULL AND scope = 'repo' AND lower(repo) = $scopeRepo" });
    params.scopeRepo = view.repo.toLowerCase();
  }
  parts.push({ index: "events_den_seq", where: `persona IS NULL AND scope = 'den' AND kind != 'talk'${denSeq === null ? "" : " AND seq >= $denSeq"}` });
  if (denSeq !== null) params.denSeq = denSeq;
  const inner = parts.map(({ index, where }) => `SELECT seq FROM events INDEXED BY ${index} WHERE ${[where, ...range].join(" AND ")}`).join(" UNION ");
  return {
    sql: `SELECT e.*, ${TALK_FIELDS} FROM (${inner} ORDER BY seq DESC LIMIT $limit) s CROSS JOIN events e ON e.seq = s.seq LEFT JOIN talk_digests d ON d.seq = e.seq ORDER BY s.seq DESC`,
    params,
  };
}

type Row = Record<string, string | number | null>;

/**
 * 記録の表（`events`）と、トランスクリプトの読み取り位置の表（`transcripts`。人格の id と `TranscriptMark` の JSON）と、
 * 前のセッションの記録の表（`sessions`。人格ごとに、ひと眠りで替えた前のセッションの id・URL・始めた時刻・替えた時刻。`PersonaSession`）と、
 * 人格が使ったツールとスキルの一覧（`tools`。名前・種類・MCP サーバー・見つけた時刻。一覧を作った時刻と覚え終えた時刻は `tools_state`）。
 */
export class Events {
  private readonly db: Database;
  /** 持ち主（`editKey`）ごとの、一番新しい書き換えのリビジョン。リビジョンは den 全体の書き換えの通し番号。 */
  private readonly edits = new Map<string, number>();
  private allEdits = 0;
  /** 持ち主ごとの、新しい `EDIT_LOG_MAX` 件の書き換え（リビジョン、記録、新しい値）。コンソールに書き換えを送る（`teamEditsSince`）。 */
  private readonly editLog = new Map<string, Array<{ rev: number; seq: number; patch: EventPatch }>>();
  /** 持ち主ごとの、覚えていない書き換えの一番新しいリビジョン（捨てた分と、忘れた分）。 */
  private readonly editFloor = new Map<string, number>();
  /** メッセージの記録ごとの、一番新しい書き換えのリビジョン（`talkEditRev`）。 */
  private readonly talkRevs = new Map<number, number>();

  /** `path` が `:memory:` ならファイルを作らない。 */
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    // 表と索引は 1 つのトランザクションで作る（文ごとにディスクへ書くと、空のファイルから作るのに 200 ms を超える）
    this.db.transaction(() => {
      this.db.exec(SCHEMA);
      this.db.exec(INDEXES);
      this.db.exec(REFS_SCHEMA);
      this.db.exec(DIGESTS_SCHEMA);
    })();
    // 取得し終えた位置の続きから、手がかりを取得する
    this.backfillRefs();
  }

  /** 手がかりを取得し終えた記録の `seq` の上限。まだ取得していなければ 0。 */
  refsUpto(): number {
    const row = this.db.query("SELECT upto FROM event_refs_state WHERE id = 1").get() as { upto: number } | null;
    return row?.upto ?? 0;
  }

  private putUpto(upto: number): void {
    this.db.query("INSERT INTO event_refs_state (id, upto) VALUES (1, $upto) ON CONFLICT (id) DO UPDATE SET upto = excluded.upto").run({ upto });
  }

  /**
   * 取得し終えた位置（`refsUpto`）より後の記録の手がかりを取得して書く。`BACKFILL_BATCH` 件ごとに、手がかりと位置を 1 つのトランザクションで書く
   * （途中で止まっても、次に開いたときに続きから取得する）。位置より後に残っていた手がかりは、取得し直す前に消す（重ねない）。
   */
  private backfillRefs(): void {
    const page = this.db.query("SELECT seq, persona, from_persona, to_persona, url, branch, body, summary, agent FROM events WHERE seq > $after ORDER BY seq LIMIT $limit");
    let after = this.refsUpto();
    for (;;) {
      const rows = page.all({ after, limit: BACKFILL_BATCH }) as Array<{ seq: number; persona: string | null; from_persona: string | null; to_persona: string | null } & RefSource>;
      if (rows.length === 0) return;
      const last = rows.at(-1)!.seq;
      this.db.transaction(() => {
        this.db.query("DELETE FROM event_refs WHERE seq > $after AND seq <= $last").run({ after, last });
        for (const row of rows) {
          const owners = row.persona === null && (row.from_persona !== null || row.to_persona !== null) ? talkRefsOwners(row.from_persona, row.to_persona) : [row.persona];
          for (const owner of owners) this.putRefs(row.seq, owner, eventRefs(row));
        }
        this.putUpto(last);
      })();
      after = last;
    }
  }

  /** 手がかりを書く。リポジトリと全体の記録の手がかりは、`persona` を空にする（メッセージの記録は `talkRefsOwners`）。 */
  putRefs(seq: number, persona: string | null, refs: readonly IssueRef[]): void {
    const insert = this.db.query("INSERT INTO event_refs (seq, persona, repo, number, pull) VALUES ($seq, $persona, $repo, $number, $pull)");
    for (const ref of refs) insert.run({ seq, persona: persona ?? "", repo: ref.repo, number: ref.number, pull: ref.pull ? 1 : 0 });
  }

  /** `den.db` のつなぎ。同じファイルの表（要約の `messages.ts` など）が使う。 */
  get database(): Database {
    return this.db;
  }

  /**
   * 人格の記録を足し、足した記録を返す。記録の issue の手がかり（`eventRefs`）も一緒に書く。
   * 人格どうしのメッセージ（`talk` で `direction` のあるもの）は `addTalk` で記録する。
   */
  add(persona: string, event: NewEvent): PersonaEvent {
    if (event.kind === "talk" && event.direction) return this.addTalk(persona, event);
    return this.insert({ persona, scope: "persona", repo: null }, event);
  }

  /** リポジトリ `repo`（`owner/repo`）の記録を足す。`repo` が null なら全体の記録。 */
  addShared(repo: string | null, event: NewEvent): PersonaEvent {
    return this.insert({ persona: null, scope: repo === null ? "den" : "repo", repo }, event);
  }

  /** `refsPersonas` は、手がかりを書く人格（既定は記録の人格）。 */
  private insert(owner: { persona: string | null; scope: "persona" | EventScope; repo: string | null }, event: NewEvent, refsPersonas: ReadonlyArray<string | null> = [owner.persona]): PersonaEvent {
    const row: Row = { ...owner, ...rowOf(event) };
    const placeholders = INSERT_COLUMNS.map((column) => `$${column}`).join(", ");
    return this.db.transaction(() => {
      const inserted = this.db
        .query(`INSERT INTO events (${INSERT_COLUMNS.join(", ")}) VALUES (${placeholders}) RETURNING *`)
        .get(Object.fromEntries(INSERT_COLUMNS.map((column) => [column, row[column] ?? null]))) as Row;
      const seq = Number(inserted.seq);
      for (const persona of refsPersonas) this.putRefs(seq, persona, eventRefs(event));
      // 開いたときに取得し終えているので、足した記録まで取得し終えたことになる
      this.putUpto(seq);
      return eventOf(inserted);
    })();
  }

  /**
   * 人格 `persona` が送った・受けたメッセージ（`direction` のある `talk`）を記録し、事実の記録を返す。
   * 本文（`msg_hash`・`body`・`summary`）は、メッセージの記録に 1 件だけ持つ。もう片方の側が先に記録したメッセージの記録があればそれを指し、
   * なければメッセージの記録を足す。事実の記録は本文を持たず、`message` にメッセージの記録の `seq` を持つ。
   * 本文のない、後から届く通知（届かなかった・断られた）は、前に送ったメッセージ（`noticeMatch`）を指す。見つからなければ何も指さない。
   * 本文が文字列でなかった（`msg_hash` のない）メッセージは、事実の記録だけを保存する。
   */
  addTalk(persona: string, event: NewEvent): PersonaEvent {
    const { msg_hash: hash, body, summary, ...fact } = event;
    return this.db.transaction(() => {
      let message: number | null = null;
      if (hash) {
        const received = event.direction === "received";
        message = this.matchTalk(persona, event);
        if (message !== null && !received) this.fillSent(message, persona, event);
        if (message === null) {
          const from = received ? (event.peer ?? null) : persona;
          const to = received ? persona : (event.peer ?? null);
          const outside = from === null || to === null;
          const talk: NewEvent = {
            at: event.at,
            kind: "talk",
            text: TALK_MESSAGE_TEXT,
            tags: ["talk"],
            msg_hash: hash,
            ...(body !== undefined ? { body } : {}),
            ...(!received && summary !== undefined ? { summary } : {}),
            ...(from !== null ? { from_persona: from } : {}),
            ...(to !== null ? { to_persona: to } : {}),
            ...(received && event.peer_name ? { from_name: event.peer_name } : {}),
            ...(!received && event.peer_name ? { to_name: event.peer_name } : {}),
            ...(outside && event.peer_address ? { peer_address: event.peer_address } : {}),
          };
          message = this.insert({ persona: null, scope: "den", repo: null }, talk, talkRefsOwners(from, to)).seq;
        }
      } else if (event.direction === "sent" && !event.tool_use_id && tailStatus(event.text) !== "sent") {
        message = this.noticeMatch(persona, event.peer ?? null, event.peer_name ?? null, event.at);
      }
      return this.insert({ persona, scope: "persona", repo: null }, { ...fact, ...(message !== null ? { message } : {}) });
    })();
  }

  /**
   * 受けた側が先に記録したメッセージの記録 `seq` に、後から突き合った送った側（`sender` の `event`）だけが知るものを書き足す
   * （記録を書き換えないルールの例外）。欠けている見出し（`summary`）・宛先の名前（`to_name`）・送り主（`from_persona`）を埋め、
   * 手がかりを書き直す（送り主の分と、見出しの分を足す）。送り主が変わったら、要約の組の鍵を付け直す（外の組で付けた鍵を外す）。
   */
  private fillSent(seq: number, sender: string, event: NewEvent): void {
    const row = this.db.query("SELECT summary, to_name, from_persona, to_persona, url, branch, body FROM events WHERE seq = $seq").get({ seq }) as Row | null;
    if (row === null) return;
    const summary = row.summary ?? event.summary ?? null;
    const toName = row.to_name ?? event.peer_name ?? null;
    const from = (row.from_persona as string | null) ?? sender;
    if (summary === row.summary && toName === row.to_name && from === row.from_persona) return;
    this.db.query("UPDATE events SET summary = $summary, to_name = $toName, from_persona = $from WHERE seq = $seq").run({ seq, summary, toName, from });
    const to = row.to_persona as string | null;
    this.db.query("DELETE FROM event_refs WHERE seq = $seq").run({ seq });
    for (const owner of talkRefsOwners(from, to)) this.putRefs(seq, owner, eventRefs({ url: row.url as string | null, branch: row.branch as string | null, body: row.body as string | null, summary: summary as string | null }));
    if (from !== row.from_persona) this.db.query("UPDATE talk_digests SET pair_key = NULL WHERE seq = $seq").run({ seq });
  }

  /**
   * 人格 `persona` が送った・受けたメッセージ（本文のあるもの）が指す、もう片方の側が先に記録したメッセージの記録。なければ null。
   * 受けたものは送った側が記録したもの（`sentMatch`）、送ったもの（届かなかった・断られたでなく、宛先が den の人格）は受けた側が記録したもの（`receivedMatch`）。
   */
  private matchTalk(persona: string, event: Pick<NewEvent, "direction" | "msg_hash" | "peer" | "at" | "text">): number | null {
    if (!event.msg_hash) return null;
    if (event.direction === "received") return this.sentMatch(event.msg_hash, persona, event.peer ?? null, event.at);
    if (event.direction !== "sent" || tailStatus(event.text) !== "sent" || !event.peer) return null;
    return this.receivedMatch(event.msg_hash, persona, event.peer, event.at);
  }

  /**
   * 受けたメッセージ（`receiver` が `receivedAt` に受けた。送り主は `sender`、分からなければ null）が指す、送った側が先に記録したメッセージの記録。なければ null。
   * 同じ `msg_hash` で、宛先が受けた人格、送り主が分かればその人格で、受けた時刻が送った時刻の `MATCH_EARLY` 前から `MATCH_LATE` 後までのもの
   * （送り主が分からなければ、時刻の差が `MATCH_WINDOW` 以内のもの）のうち、まだ受けた側がなく、届かなかった・断られたでないもの。
   * 時刻の差が一番小さいもの（同じなら `seq` の大きいもの）。
   */
  private sentMatch(hash: string, receiver: string, sender: string | null, receivedAt: number): number | null {
    const match = this.db
      .query(
        `SELECT g.seq FROM events g WHERE g.kind = 'talk' AND g.msg_hash = $hash AND g.persona IS NULL AND g.to_persona = $receiver
           AND g.at >= $at - $late AND g.at <= $at + $early
           AND (CASE WHEN $sender IS NULL THEN abs(g.at - $at) <= $unknown ELSE g.from_persona = $sender END)
           AND NOT EXISTS (SELECT 1 FROM events f WHERE f.message = g.seq AND (f.direction = 'received' OR ${failedSql("f")}))
         ORDER BY abs(g.at - $at), g.seq DESC LIMIT 1`,
      )
      .get({ hash, receiver, sender, at: receivedAt, early: MATCH_EARLY, late: MATCH_LATE, unknown: MATCH_WINDOW }) as { seq: number } | null;
    return match?.seq ?? null;
  }

  /**
   * 送ったメッセージ（`sender` が `receiver` へ `sentAt` に送った）が指す、受けた側が先に記録したメッセージの記録。なければ null。
   * 同じ `msg_hash` で、宛先が合い、受けた時刻が送った時刻の `MATCH_EARLY` 前から `MATCH_LATE` 後までのもの。送り主は `sender` か、分からなければ時刻の差が `MATCH_WINDOW` 以内のもの。
   * まだ送った側がないもののうち、時刻の差が一番小さいもの（同じなら `seq` の大きいもの）。
   */
  private receivedMatch(hash: string, sender: string, receiver: string, sentAt: number): number | null {
    const match = this.db
      .query(
        `SELECT g.seq FROM events g WHERE g.kind = 'talk' AND g.msg_hash = $hash AND g.persona IS NULL AND g.to_persona = $receiver
           AND g.at >= $at - $early AND g.at <= $at + $late
           AND (CASE WHEN g.from_persona IS NULL THEN abs(g.at - $at) <= $unknown ELSE g.from_persona = $sender END)
           AND NOT EXISTS (SELECT 1 FROM events f WHERE f.message = g.seq AND f.direction = 'sent')
         ORDER BY abs(g.at - $at), g.seq DESC LIMIT 1`,
      )
      .get({ hash, sender, receiver, at: sentAt, early: MATCH_EARLY, late: MATCH_LATE, unknown: MATCH_WINDOW }) as { seq: number } | null;
    return match?.seq ?? null;
  }

  /**
   * 後から届く通知（`persona` が `at` に受けた、届かなかった・断られた）が指すメッセージの記録。なければ null。
   * その人格が同じ相手（人格の id、den の外なら送った記録の `peer_name`）へ送ったメッセージで、メッセージの時刻が通知の前の `MATCH_WINDOW` 以内のもの
   * のうち、まだ受けた側も、届かなかった・断られたもないもの。一番新しいもの（同じなら `seq` の大きいもの）。相手が分からなければ null。
   */
  private noticeMatch(persona: string, peer: string | null, name: string | null, at: number): number | null {
    if (peer === null && name === null) return null;
    const match = this.db
      .query(
        `SELECT g.seq FROM events f JOIN events g ON g.seq = f.message
         WHERE f.persona = $persona AND f.at >= $at - $window - $late AND f.at <= $at + $late AND f.kind = 'talk' AND f.direction = 'sent' AND f.message IS NOT NULL
           AND g.at <= $at AND g.at >= $at - $window
           AND (CASE WHEN $peer IS NOT NULL THEN f.peer = $peer ELSE f.peer_name = $name END)
           AND NOT EXISTS (SELECT 1 FROM events x WHERE x.message = g.seq AND (x.direction = 'received' OR ${failedSql("x")}))
         ORDER BY g.at DESC, g.seq DESC LIMIT 1`,
      )
      .get({ persona, peer, name, at, window: MATCH_WINDOW, late: MATCH_LATE }) as { seq: number } | null;
    return match?.seq ?? null;
  }

  /**
   * メッセージの記録 `seqs` の届き方。受けた側の事実の記録があれば `delivered`、なければ届かなかった・断られたの事実の記録の届き方、
   * どちらもなければ `sent`。メッセージの記録でない `seq` は持たない。
   */
  statusOf(seqs: readonly number[]): Map<number, TalkStatus> {
    const result = new Map<number, TalkStatus>();
    if (seqs.length === 0) return result;
    const rows = this.db
      .query(
        `SELECT g.seq AS seq, f.direction AS direction, f.text AS text FROM events g LEFT JOIN events f ON f.message = g.seq
         WHERE g.seq IN (SELECT value FROM json_each($seqs)) AND g.kind = 'talk' AND g.persona IS NULL ORDER BY f.seq`,
      )
      .all({ seqs: JSON.stringify(seqs) }) as Array<{ seq: number; direction: string | null; text: string | null }>;
    for (const row of rows) {
      const had = result.get(row.seq) ?? "sent";
      if (had === "delivered" || row.direction === null) {
        result.set(row.seq, had);
        continue;
      }
      if (row.direction === "received") result.set(row.seq, "delivered");
      else if (had === "sent") result.set(row.seq, tailStatus(row.text ?? ""));
    }
    return result;
  }

  /**
   * 人格たち `personas` の記録と、リポジトリの記録と全体の記録を、新しい順（`seq` の大きい順）に `limit` 件まで。`before` はその `seq` より古いもの。
   * 持ち主（人格の記録は人格の id、リポジトリの記録は `owner/repo` の小文字）を添える。
   * 人格どうしのメッセージは、送り主か宛先が `personas` のどれかのメッセージの記録を 1 通 1 件で出し、メッセージを指す事実の記録は出さない。
   * `hiddenDen` は除く den の記録（`kind` が `den`）の文。リポジトリの記録は、リポジトリが `repos`（`owner/repo`。大文字と小文字は区別しない）のどれかのものだけ。
   * `denSince` があれば、全体の記録（メッセージの記録は除く）は `at` がそれ以後のものだけ（#774。`denSeqFrom` で `seq` の下限に直して絞る）。
   * `more` は、返さなかった古い記録がまだあるか。
   */
  across(
    personas: readonly string[],
    before: number | undefined,
    limit: number,
    hiddenDen: readonly string[] = [],
    repos: readonly string[] = [],
    denSince: number | null = null,
  ): { events: Array<EventOwner & { event: PersonaEvent }>; more: boolean } {
    const denSeq = this.denSeqFrom(denSince);
    const rows = this.db
      .query(
        `WITH shown AS (SELECT value AS persona FROM json_each($personas))
         SELECT e.*, ${TALK_FIELDS} FROM events e LEFT JOIN talk_digests d ON d.seq = e.seq
         WHERE ((e.persona IN (SELECT persona FROM shown) AND NOT (e.kind = 'talk' AND e.message IS NOT NULL))
             OR (e.persona IS NULL AND ((e.scope = 'den' AND e.kind != 'talk'${denSeq === null ? "" : " AND e.seq >= $denSeq"}) OR (e.scope = 'repo' AND lower(e.repo) IN (SELECT lower(value) FROM json_each($repos)))))
             OR (e.persona IS NULL AND e.kind = 'talk' AND (e.from_persona IN (SELECT persona FROM shown) OR e.to_persona IN (SELECT persona FROM shown))))
           ${before === undefined ? "" : "AND e.seq < $before"}
           AND NOT (e.kind = 'den' AND e.text IN (SELECT value FROM json_each($hidden)))
         ORDER BY e.seq DESC LIMIT $limit`,
      )
      .all({
        personas: JSON.stringify(personas),
        repos: JSON.stringify(repos),
        hidden: JSON.stringify(hiddenDen),
        limit: limit + 1,
        ...(before === undefined ? {} : { before }),
        ...(denSeq === null ? {} : { denSeq }),
      }) as Row[];
    return { events: rows.slice(0, limit).map((row) => ({ ...ownerOf(row), event: eventOf(row) })), more: rows.length > limit };
  }

  /**
   * リポジトリ 1 つ分の記録を、新しい順（`seq` の大きい順）に `limit` 件まで。`after` はその `seq` より新しいもの、`before` はより古いもの。
   * 人格の記録は人格の id を添え、ほかは null。`more` は、絞った結果のうち返さなかった古い記録がまだあるか。
   */
  team(view: TeamView, range: Pick<EventsRange, "after" | "before">, limit: number): { events: Array<PersonaEvent & { persona: string | null }>; more: boolean } {
    const { sql, params } = teamQuery(view, this.denSeqFrom(view.denSince), range, limit + 1);
    const rows = this.db.query(sql).all(params) as Row[];
    return { events: rows.slice(0, limit).map((row) => ({ ...eventOf(row), persona: ownerOf(row).persona })), more: rows.length > limit };
  }

  /** `team` の問い合わせの EXPLAIN QUERY PLAN の `detail`（表をなめず、全部を並べ替えないかを確かめる）。 */
  teamPlan(view: TeamView, range: Pick<EventsRange, "after" | "before">, limit: number): string[] {
    const { sql, params } = teamQuery(view, this.denSeqFrom(view.denSince), range, limit);
    return (this.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(params) as Array<{ detail: string }>).map((row) => row.detail);
  }

  /**
   * `personas` が送った・受けたメッセージの記録のうち、`seq` が `after` 以前で、`after` より後に事実の記録が付いたもの（新しい順）。
   * 事実の記録が付くと、届き方が変わるか、分からなかった送り主・宛先の名前・見出しが埋まる（`fillSent`）。書き換えのリビジョンは上がらないので、これで見つける。
   */
  talksTouched(personas: readonly string[], after: number): Array<PersonaEvent & { persona: null }> {
    const rows = this.db
      .query(
        `SELECT e.*, ${TALK_FIELDS} FROM events e LEFT JOIN talk_digests d ON d.seq = e.seq
         WHERE e.seq IN (SELECT f.message FROM events f NOT INDEXED WHERE f.seq > $after AND f.message IS NOT NULL AND f.message <= $after)
           AND e.persona IS NULL AND e.kind = 'talk'
           AND (e.from_persona IN (SELECT value FROM json_each($personas)) OR e.to_persona IN (SELECT value FROM json_each($personas)))
         ORDER BY e.seq DESC`,
      )
      .all({ after, personas: JSON.stringify(personas) }) as Row[];
    return rows.map((row) => ({ ...eventOf(row), persona: null }));
  }

  /**
   * 記録 `seqs` の issue の手がかり。`seq` ごと。手がかりのない記録は持たない。`persona` は手がかりを書いた人格（リポジトリと全体の記録は null）で、
   * リポジトリのない手がかりはその人格のリポジトリのもの。メッセージの記録には、それを指す事実の記録の手がかり（ブランチ名）も入れる。
   */
  refsOf(seqs: readonly number[]): Map<number, OwnedRef[]> {
    const result = new Map<number, OwnedRef[]>();
    if (seqs.length === 0) return result;
    const rows = this.db
      .query(
        `WITH s AS (SELECT value AS seq FROM json_each($seqs))
         SELECT r.seq AS seq, r.persona AS persona, r.repo AS repo, r.number AS number, r.pull AS pull, r.rowid AS row FROM event_refs r WHERE r.seq IN (SELECT seq FROM s)
         UNION ALL
         SELECT f.message, r.persona, r.repo, r.number, r.pull, r.rowid FROM events f JOIN event_refs r ON r.seq = f.seq
           WHERE f.message IN (SELECT seq FROM s) AND f.kind = 'talk'
         ORDER BY row`,
      )
      .all({ seqs: JSON.stringify(seqs) }) as Array<{ seq: number; persona: string; repo: string | null; number: number; pull: number }>;
    for (const row of rows) {
      const refs = result.get(row.seq) ?? [];
      refs.push({ persona: row.persona || null, repo: row.repo, number: row.number, pull: row.pull === 1 });
      result.set(row.seq, refs);
    }
    return result;
  }

  /**
   * 記録 `seqs` のブランチ（#724）。`seq` ごと。ブランチのない記録は持たない。`persona` は記録の人格（リポジトリの記録は null）、`at` は記録の時刻。
   * メッセージの記録には、それを指す事実の記録のブランチを、事実の記録の人格で入れる。
   */
  branchesOf(seqs: readonly number[]): Map<number, OwnedBranch[]> {
    const result = new Map<number, OwnedBranch[]>();
    if (seqs.length === 0) return result;
    const rows = this.db
      .query(
        `WITH s AS (SELECT value AS seq FROM json_each($seqs))
         SELECT e.seq AS seq, e.persona AS persona, e.branch AS branch, e.at AS at FROM events e WHERE e.seq IN (SELECT seq FROM s) AND e.branch IS NOT NULL AND e.branch != ''
         UNION
         SELECT f.message, f.persona, f.branch, f.at FROM events f
           WHERE f.message IN (SELECT seq FROM s) AND f.kind = 'talk' AND f.branch IS NOT NULL AND f.branch != ''`,
      )
      .all({ seqs: JSON.stringify(seqs) }) as Array<{ seq: number; persona: string | null; branch: string; at: number }>;
    for (const row of rows) {
      const branches = result.get(row.seq) ?? [];
      branches.push({ persona: row.persona, branch: row.branch, at: row.at });
      result.set(row.seq, branches);
    }
    return result;
  }

  /**
   * 番号が `numbers` のどれかの手がかりを持つ記録と、ブランチが `branches` のどれかの記録（#724）を、新しい順に `limit` 件まで。`before` はその `seq` より古いもの。人格の id を添える。
   * 手がかりのリポジトリが `repo`（大文字と小文字は区別しない）か、リポジトリのない手がかりで人格が `personas` のどれかのもの。
   * ブランチは、人格が `personas` のどれかの記録か、リポジトリが `repo` のリポジトリの記録のもの。
   * 事実の記録の手がかり・ブランチは、指すメッセージの記録のものとして取得し、事実の記録は返さない。
   * 番号が同じでも PR と issue の取り違えはありうるので、結ぶかは呼ぶ側が `linkIssues` で確かめる。
   */
  referring(repo: string, numbers: readonly number[], personas: readonly string[], limit: number, branches: readonly string[] = [], before?: number): Array<EventOwner & { event: PersonaEvent }> {
    if (numbers.length === 0 && branches.length === 0) return [];
    const rows = this.db
      .query(
        `SELECT e.*, ${TALK_FIELDS} FROM events e LEFT JOIN talk_digests d ON d.seq = e.seq WHERE e.seq IN (
           SELECT COALESCE(f.message, r.seq) FROM event_refs r LEFT JOIN events f ON f.seq = r.seq AND f.kind = 'talk' AND f.message IS NOT NULL
           WHERE r.number IN (SELECT value FROM json_each($numbers))
             AND (lower(r.repo) = $repo OR (r.repo IS NULL AND r.persona IN (SELECT value FROM json_each($personas))))
           UNION
           SELECT CASE WHEN b.kind = 'talk' AND b.message IS NOT NULL THEN b.message ELSE b.seq END FROM events b
           WHERE b.branch IN (SELECT value FROM json_each($branches))
             AND (b.persona IN (SELECT value FROM json_each($personas)) OR (b.persona IS NULL AND b.scope = 'repo' AND lower(b.repo) = $repo))
         ) AND NOT (e.kind = 'talk' AND e.message IS NOT NULL) ${before === undefined ? "" : "AND e.seq < $before"} ORDER BY e.seq DESC LIMIT $limit`,
      )
      .all({
        numbers: JSON.stringify(numbers),
        branches: JSON.stringify(branches),
        repo: repo.toLowerCase(),
        personas: JSON.stringify(personas),
        limit,
        ...(before === undefined ? {} : { before }),
      }) as Row[];
    return rows.map((row) => ({ ...ownerOf(row), event: eventOf(row) }));
  }

  /**
   * 人格の記録を新しい順に `limit` 件まで。`after` はその `seq` より新しいもの、`before` はより古いもの。`oldestFirst` なら古い順に（`after` の直後から）。
   * `atOrder` なら `at` の新しい順（同じ `at` なら `seq` の大きい順）に。
   * `more` は、絞った結果が `limit` 件より多く、返さなかった分があるか（並べた順で、返した分の後ろにまだ続くか）。
   */
  page(view: EventView, query: EventsRange = {}, limit = 100): { events: PersonaEvent[]; more: boolean } {
    const rows = this.list(view, query, limit + 1);
    return { events: rows.slice(0, limit), more: rows.length > limit };
  }

  /**
   * 範囲 `view` の記録を新しい順に `limit` 件まで。`after` はその `seq` より新しいもの、`before` はより古いもの。`oldestFirst` なら古い順に。
   * `atOrder` なら `at` の新しい順（同じ `at` なら `seq` の大きい順）に。
   */
  list(view: EventView, range: EventsRange = {}, limit = 100): PersonaEvent[] {
    const { sql, params } = listQuery(view, range, limit);
    return (this.db.query(sql).all(params) as Row[]).map(eventOf);
  }

  /** `list` の問い合わせの EXPLAIN QUERY PLAN の `detail`（索引に当たるかを確かめる）。 */
  listPlan(view: EventView, range: EventsRange = {}, limit = 100): string[] {
    const { sql, params } = listQuery(view, range, limit);
    return (this.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(params) as Array<{ detail: string }>).map((row) => row.detail);
  }

  /** `range` の問い合わせの EXPLAIN QUERY PLAN の `detail`（階層ごと）。 */
  rangePlan(view: EventView): string[] {
    const { parts, params } = viewParts(view);
    return parts.flatMap((part) => {
      const used = Object.fromEntries(Object.entries(params).filter(([key]) => part.where.includes(`$${key}`)));
      return (this.db.query(`EXPLAIN QUERY PLAN SELECT MIN(seq), MAX(seq) FROM events WHERE ${part.where}`).all(used) as Array<{ detail: string }>).map((row) => row.detail);
    });
  }

  /**
   * 時刻 `since` 以後の最初の全体の記録（メッセージの記録は除く）の `seq`。全体の記録を `seq` の下限で絞るのに使う（#774）。
   * 索引 `events_den_at` の端を 1 件読むだけ。`since` が null（か数でない）なら null（絞らない）。その時刻以後の全体の記録がなければ、
   * 今まで振った一番大きい `seq` の次（全部を除く）。全体の記録は den が記録した時刻で足すので、`at` と `seq` は同じ順に並ぶとみなす。
   */
  denSeqFrom(since: number | null): number | null {
    if (since === null || !Number.isFinite(since)) return null;
    const row = this.db
      .query("SELECT seq FROM events INDEXED BY events_den_at WHERE persona IS NULL AND scope = 'den' AND kind != 'talk' AND at >= $since ORDER BY at, seq LIMIT 1")
      .get({ since }) as { seq: number } | null;
    return row?.seq ?? this.latest() + 1;
  }

  /** 全部の人格の記録のうち、一番新しい `seq`。記録がなければ 0。 */
  latest(): number {
    const row = this.db.query("SELECT MAX(seq) AS latest FROM events").get() as { latest: number | null };
    return row.latest ?? 0;
  }

  /** 種類が `kind` の記録のうち、一番新しい `seq`。なければ 0。 */
  latestOfKind(kind: EventKind): number {
    const row = this.db.query("SELECT MAX(seq) AS latest FROM events WHERE kind = $kind").get({ kind }) as { latest: number | null };
    return row.latest ?? 0;
  }

  /** 種類が `kind` の記録のうち、`after` より新しいもの（全部の人格の分）を古い順に。人格の id を添える。 */
  ofKind(kind: EventKind, after: number): Array<{ persona: string; event: PersonaEvent }> {
    const rows = this.db.query("SELECT * FROM events WHERE kind = $kind AND seq > $after ORDER BY seq").all({ kind, after }) as Row[];
    return rows.map((row) => ({ persona: String(row.persona), event: eventOf(row) }));
  }

  /**
   * 人格 `persona` が `since` 以後に den の人格から受けたメッセージのうち、要約の `act` が依頼か質問で、受けた後に送り主へメッセージを送っていないものがあるか。
   * 届かなかった・断られたメッセージは、受けた依頼にも返事にも数えない。要約をまだ作っていないメッセージは数えない（作り終えた後の見回りで数える）。
   */
  hasUnrepliedRequest(persona: string, since: number): boolean {
    const row = this.db
      .query(
        `SELECT 1 FROM events m JOIN talk_digests d ON d.seq = m.seq
         WHERE m.persona IS NULL AND m.kind = 'talk' AND m.to_persona = $persona AND m.from_persona IS NOT NULL AND m.from_persona != $persona
           AND m.at >= $since AND d.act IN ('request', 'question')
           AND NOT EXISTS (SELECT 1 FROM events f WHERE f.message = m.seq AND ${failedSql("f")})
           AND NOT EXISTS (
             SELECT 1 FROM events r WHERE r.persona IS NULL AND r.kind = 'talk' AND r.from_persona = $persona AND r.to_persona = m.from_persona
               AND (r.at > m.at OR (r.at = m.at AND r.seq > m.seq))
               AND NOT EXISTS (SELECT 1 FROM events g WHERE g.message = r.seq AND ${failedSql("g")})
           )
         LIMIT 1`,
      )
      .get({ persona, since });
    return row !== null;
  }

  /** `seq` が `after` より大きい記録を、階層を問わず `seq` の順に `limit` 件まで（速報の材料。#1051）。表の行のまま返し、null の列は持たない。 */
  after(after: number, limit: number): Array<Record<string, string | number>> {
    const rows = this.db.query("SELECT * FROM events WHERE seq > $after ORDER BY seq LIMIT $limit").all({ after, limit }) as Row[];
    return rows.map((row) => Object.fromEntries(Object.entries(row).filter((entry): entry is [string, string | number] => entry[1] !== null)));
  }

  /** 範囲 `view` の一番新しい `seq`。記録がなければ null。 */
  newest(view: EventView): number | null {
    return this.range(view).newest;
  }

  /** 範囲 `view` の一番古い `seq` と一番新しい `seq`。記録がなければどちらも null。 */
  range(view: EventView): { oldest: number | null; newest: number | null } {
    const { parts, params } = viewParts(view);
    let oldest: number | null = null;
    let newest: number | null = null;
    // 階層ごとに引いて合わせる（それぞれ索引の端を読むだけ）
    for (const part of parts) {
      const used = Object.fromEntries(Object.entries(params).filter(([key]) => part.where.includes(`$${key}`)));
      const row = this.db.query(`SELECT MIN(seq) AS oldest, MAX(seq) AS newest FROM events WHERE ${part.where}`).get(used) as { oldest: number | null; newest: number | null };
      if (row.oldest !== null) oldest = oldest === null ? row.oldest : Math.min(oldest, row.oldest);
      if (row.newest !== null) newest = newest === null ? row.newest : Math.max(newest, row.newest);
    }
    return { oldest, newest };
  }

  /** リンク先が `url` の記録（大文字と小文字を区別しない）。`persona` を渡せばその人格のものだけ。新しい順。 */
  withUrl(url: string, persona?: string): PersonaEvent[] {
    const target = url.toLowerCase();
    const rows =
      persona === undefined
        ? this.db.query("SELECT * FROM events WHERE lower(url) = $url ORDER BY seq DESC").all({ url: target })
        : this.db.query("SELECT * FROM events WHERE persona = $persona AND lower(url) = $url ORDER BY seq DESC").all({ url: target, persona });
    return (rows as Row[]).map(eventOf);
  }

  /**
   * タイトルのない `github`・`pr` の記録のうち、`at` が `since` 以降で、リンク先が `repo` の issue・PR（`https://github.com/<repo>/(pull|issues)/<n>`、後ろに `#…` があっても）のもの。
   * リンク先は大文字と小文字を区別しない。
   */
  untitled(repo: string, since: number): Array<{ seq: number; url: string }> {
    const prefix = `https://github.com/${repo.toLowerCase()}/`;
    // 番号の後ろの `#…` を外した残りが `pull/<数字>`・`issues/<数字>` のもの
    const rows = this.db
      .query(
        `WITH found AS (
           SELECT seq, url, substr(lower(url), length($prefix) + 1) AS rest FROM events
           WHERE lower(url) >= $prefix AND lower(url) < $upper AND title IS NULL AND kind IN ('github', 'pr') AND at >= $since
         ), cut AS (
           SELECT seq, url, CASE WHEN instr(rest, '#') > 0 THEN substr(rest, 1, instr(rest, '#') - 1) ELSE rest END AS path FROM found
         )
         SELECT seq, url FROM cut
         WHERE (path GLOB 'pull/[1-9]*' AND NOT substr(path, 6) GLOB '*[^0-9]*') OR (path GLOB 'issues/[1-9]*' AND NOT substr(path, 8) GLOB '*[^0-9]*')
         ORDER BY seq`,
      )
      .all({ since, prefix, upper: `${prefix}\u{10FFFF}` });
    return rows as Array<{ seq: number; url: string }>;
  }

  /**
   * タイトルのない記録 `seq` にタイトルを書き足す。タイトルがあれば変えない。書き足したら、den 全体の書き換えの数（`editTotal`）を 1 上げ、
   * その記録の持ち主（人格・リポジトリ・全体）の書き換えのリビジョンをその数にして true。
   */
  putTitle(seq: number, title: string): boolean {
    const row = this.db.query("UPDATE events SET title = $title WHERE seq = $seq AND title IS NULL RETURNING persona, scope, repo").get({ seq, title }) as Row | null;
    if (row === null) return false;
    this.pushEdit([editKey(ownerOf(row))], seq, { title });
    return true;
  }

  /**
   * 要約のない、サブエージェントの結果の要約の記録（`agent` と `body` を持ち `summary` のないもの）を、新しい順（`at`、`seq`）に `limit` 件まで。
   * `body` はサブエージェントの最後の発言（伏せたもの）。
   */
  pendingReturns(limit: number): Array<{ seq: number; body: string; agent_name: string | null; agent_description: string | null }> {
    return this.db
      .query(
        `SELECT seq, body, agent_name, agent_description FROM events INDEXED BY events_returned
         WHERE agent IS NOT NULL AND body IS NOT NULL AND summary IS NULL ORDER BY at DESC, seq DESC LIMIT $limit`,
      )
      .all({ limit }) as Array<{ seq: number; body: string; agent_name: string | null; agent_description: string | null }>;
  }

  /**
   * サブエージェントの結果の要約の記録 `seq` に要約を書く。要約があれば変えない。書いたら、その記録の持ち主の書き換えのリビジョンを上げて true（コンソールに送る）。
   */
  putReturnSummary(seq: number, summary: string): boolean {
    // 要約と手がかりは 1 つのトランザクションで書き、書き換えはその中で覚える（書けなければ、覚えずに投げる）
    return this.db.transaction(() => {
      const row = this.db
        .query("UPDATE events SET summary = $summary WHERE seq = $seq AND agent IS NOT NULL AND body IS NOT NULL AND summary IS NULL RETURNING persona, scope, repo")
        .get({ seq, summary }) as Row | null;
      if (row === null) return false;
      // 結果の要約の記録の issue の手がかりは、要約からだけ取得する（足したときは要約がまだない）
      this.putRefs(seq, (row.persona as string | null) ?? null, eventRefs({ summary }));
      this.pushEdit([editKey(ownerOf(row))], seq, { summary });
      return true;
    })();
  }

  /** 書き換えを持ち主 `keys` ごとに覚え、den 全体の書き換えの数を 1 上げ、その数（書き換えのリビジョン）を返す。 */
  private pushEdit(keys: readonly string[], seq: number, patch: EventPatch): number {
    const rev = ++this.allEdits;
    for (const key of keys) {
      this.edits.set(key, rev);
      const log = this.editLog.get(key) ?? [];
      log.push({ rev, seq, patch });
      if (log.length > EDIT_LOG_MAX) this.editFloor.set(key, log.splice(0, log.length - EDIT_LOG_MAX).at(-1)!.rev);
      this.editLog.set(key, log);
    }
    return rev;
  }

  /** メッセージの記録 `seq`。要約を添える。メッセージの記録でなければ null。 */
  talk(seq: number): PersonaEvent | null {
    const row = this.db
      .query(`SELECT e.*, ${TALK_FIELDS} FROM events e LEFT JOIN talk_digests d ON d.seq = e.seq WHERE e.seq = $seq AND e.kind = 'talk' AND e.persona IS NULL`)
      .get({ seq }) as Row | null;
    return row ? eventOf(row) : null;
  }

  /**
   * 記録 `seq` が人格（サブエージェントも）の Bash の記録なら、その人格の id と、伏せたコマンドを返す。
   * 記録がない、人格の記録でない、Bash のコマンドを持たないなら null。
   */
  bashCommand(seq: number): { persona: string; command: string } | null {
    const row = this.db
      .query(`SELECT persona, command FROM events WHERE seq = $seq AND persona IS NOT NULL AND tool = 'Bash' AND command IS NOT NULL AND command != ''`)
      .get({ seq }) as { persona: string; command: string } | null;
    return row ? { persona: row.persona, command: row.command } : null;
  }

  /**
   * メッセージの記録 `seq` の要約（要約・`act`・フラグ・フラグを付けられるか）が変わった。今の値を書き換えとして覚え、送り主と宛先の人格の範囲の書き換えのリビジョンを上げる。
   * 書き換えのリビジョンを返す。メッセージの記録でなければ null。
   */
  noteTalkEdit(seq: number): number | null {
    const event = this.talk(seq);
    if (event === null) return null;
    const keys = [event.from_persona, event.to_persona].filter((persona): persona is string => !!persona).map(talkKey);
    const rev = this.pushEdit([...new Set(keys)], seq, {
      digest: event.digest ?? null,
      act: event.act ?? null,
      flagged_at: event.flagged_at ?? null,
      flaggable: event.flaggable === true,
    });
    this.talkRevs.set(seq, rev);
    return rev;
  }

  /** メッセージの記録 `seq` の一番新しい書き換えのリビジョン。起動してから書き換えていなければ 0。 */
  talkEditRev(seq: number): number {
    return this.talkRevs.get(seq) ?? 0;
  }

  /** 人格の覚えている書き換えを消す（おいとましたとき）。書き換えのリビジョンはそのまま（同じ id で増やし直した担当のリビジョンを戻さない）。 */
  forgetEdits(persona: string): void {
    for (const key of [editKey({ persona, repo: null }), talkKey(persona)]) {
      this.editLog.delete(key);
      this.editFloor.set(key, this.edits.get(key) ?? 0);
    }
  }

  /** 範囲 `view` の記録の書き換えのリビジョン。範囲の記録にタイトルを書き足す・要約が変わるたびに増える。起動し直したら 0 から。 */
  editRev(view: EventView): number {
    return Math.max(0, ...viewKeys(view).map((key) => this.edits.get(key) ?? 0));
  }

  /** den 全体の記録の書き換えの数。タイトルを書き足す・要約が変わるたびに 1 増える。起動し直したら 0 から。 */
  editTotal(): number {
    return this.allEdits;
  }

  /**
   * リポジトリ 1 つ分の記録の、書き換えのリビジョンが `rev` より後の書き換え（書き足したタイトル、メッセージの要約）を古い順に。覚えている分（持ち主ごとに新しい `EDIT_LOG_MAX` 件）で出せないとき
   * （`rev` より後の書き換えを捨てたか、`rev` が今のリビジョンより大きい）は null。`rev` は den 全体の書き換えの数（`editTotal`）と比べる（メンバーが減っても、範囲のリビジョンが戻らない）。
   */
  teamEditsSince(view: TeamView, rev: number): EventEdit[] | null {
    if (rev > this.allEdits) return null;
    if (rev === this.allEdits) return [];
    const keys = teamKeys(view);
    if (keys.some((key) => (this.editFloor.get(key) ?? 0) > rev)) return null;
    const seen = new Set<number>();
    return keys
      .flatMap((key) => (this.editLog.get(key) ?? []).filter((edit) => edit.rev > rev))
      .sort((a, b) => a.rev - b.rev)
      .filter((edit) => !seen.has(edit.rev) && seen.add(edit.rev))
      .map(({ seq, rev: at, patch }) => ({ seq, rev: at, ...patch }));
  }

  /** 人格の読み取り位置。なければ（まだ読んでいない）null。JSON として読めない位置も、形の合わない位置と同じく持っていないものとして null にし、den のログに残す。 */
  mark(persona: string): TranscriptMark | null {
    const row = this.db.query("SELECT mark FROM transcripts WHERE persona = $persona").get({ persona }) as { mark: string } | null;
    if (!row) return null;
    try {
      return markOf(JSON.parse(row.mark));
    } catch (error) {
      console.error(`talk: ${persona} のカーソルを読めないので、カーソルの記録がない人格として読みます（${errorHead(error)}）`);
      return null;
    }
  }

  /** 人格の読み取り位置を書く。null なら消す。 */
  putMark(persona: string, mark: TranscriptMark | null): void {
    if (mark === null) this.db.query("DELETE FROM transcripts WHERE persona = $persona").run({ persona });
    else this.db.query("INSERT INTO transcripts (persona, mark) VALUES ($persona, $mark) ON CONFLICT (persona) DO UPDATE SET mark = excluded.mark").run({ persona, mark: JSON.stringify(mark) });
  }

  /** トランスクリプトから取得した記録と、その人格の読み取り位置を 1 つのトランザクションで書く。途中で止まっても、記録だけが残って重なることはない。 */
  addFromTranscript(persona: string, events: readonly NewEvent[], mark: TranscriptMark): void {
    this.db.transaction(() => {
      for (const event of events) this.add(persona, event);
      this.putMark(persona, mark);
    })();
  }

  /** ツールとスキルの一覧に `names` を足し、一覧になかったもの（足した順）を返す。同じ名前が 2 つあれば 1 つだけ足す。 */
  addTools(names: readonly ToolName[], at: number): ToolName[] {
    const insert = this.db.query("INSERT OR IGNORE INTO tools (name, kind, server, found_at) VALUES ($name, $kind, $server, $at)");
    return this.db.transaction(() => names.filter((found) => insert.run({ name: found.name, kind: found.kind, server: found.server, at }).changes > 0))();
  }

  /** ツールとスキルの一覧を、見つけた順に返す。 */
  toolNames(): ToolName[] {
    return this.db.query("SELECT name, kind, server FROM tools ORDER BY seq").all() as ToolName[];
  }

  /** ツールとスキルの一覧を作った時刻と、覚え終えた時刻（まだなら null）。一覧をまだ作っていなければ null。 */
  toolsState(): { created_at: number; learned_at: number | null } | null {
    return this.db.query("SELECT created_at, learned_at FROM tools_state WHERE id = 1").get() as { created_at: number; learned_at: number | null } | null;
  }

  /** ツールとスキルの一覧を作った時刻を `now` にして返す。もう残していれば変えず、残した時刻を返す。 */
  putToolsCreatedAt(now: number): number {
    this.db.query("INSERT OR IGNORE INTO tools_state (id, created_at) VALUES (1, $now)").run({ now });
    return this.toolsState()!.created_at;
  }

  /** 覚え終えた時刻を `now` にし、一覧の件数を返す。一覧をまだ作っていない、もう覚え終えていれば null。 */
  finishToolsLearning(now: number): number | null {
    return this.db.transaction(() => {
      if (this.db.query("UPDATE tools_state SET learned_at = $now WHERE id = 1 AND learned_at IS NULL").run({ now }).changes === 0) return null;
      return (this.db.query("SELECT COUNT(*) AS count FROM tools").get() as { count: number }).count;
    })();
  }

  /** `at` が `cutoff` より古い記録と、消したメッセージの記録を指す事実の記録を消し、消した数を返す。 */
  prune(cutoff: number): number {
    return this.db.transaction(() => {
      let removed = this.db.query("DELETE FROM events WHERE at < $cutoff").run({ cutoff }).changes;
      if (removed > 0) removed += this.db.query("DELETE FROM events WHERE message IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events g WHERE g.seq = events.message)").run().changes;
      // 消した記録の手がかりと要約も消す
      if (removed > 0) {
        this.db.query("DELETE FROM event_refs WHERE seq NOT IN (SELECT seq FROM events)").run();
        this.db.query("DELETE FROM talk_digests WHERE seq NOT IN (SELECT seq FROM events)").run();
      }
      return removed;
    })();
  }

  /** `ended_at` が `cutoff` より古い前のセッションの記録を消し、消した数を返す。 */
  pruneSessions(cutoff: number): number {
    return this.db.query("DELETE FROM sessions WHERE ended_at < $cutoff").run({ cutoff }).changes;
  }

  /** 人格の前のセッションの記録を 1 件足す。 */
  addSession(persona: string, session: PersonaSession & { ended_at: number }): void {
    this.db
      .query("INSERT INTO sessions (persona, session_id, url, started_at, ended_at) VALUES ($persona, $session_id, $url, $started_at, $ended_at)")
      .run({ persona, ...session });
  }

  /** 人格の前のセッションの記録を `started_at` の新しい順（分からないものは後ろ。同じなら足した順の逆）に `limit` 件まで。 */
  sessions(persona: string, limit: number): PersonaSession[] {
    return this.db
      .query(
        "SELECT session_id, url, started_at, ended_at FROM sessions WHERE persona = $persona ORDER BY started_at IS NULL, started_at DESC, seq DESC LIMIT $limit",
      )
      .all({ persona, limit }) as PersonaSession[];
  }

  /** 人格の前のセッションすべての id（緊急停止で、前のセッションが残したコマンドを探す。#1337）。 */
  sessionIds(persona: string): string[] {
    const rows = this.db.query("SELECT DISTINCT session_id FROM sessions WHERE persona = $persona").all({ persona }) as Array<{ session_id: string }>;
    return rows.map((row) => row.session_id);
  }

  /** 人格の前のセッションのうち、`since` 以後に替えたものの id（速報の材料に、その範囲のトランスクリプトを読む。#1051）。 */
  sessionsEndedSince(persona: string, since: number): string[] {
    const rows = this.db.query("SELECT session_id FROM sessions WHERE persona = $persona AND ended_at >= $since ORDER BY seq").all({ persona, since }) as Array<{ session_id: string }>;
    return rows.map((row) => row.session_id);
  }

  close(): void {
    this.db.close();
  }
}

/** 起動したとき、各人格の読み取り位置を `den.db` から、読み込んだ `store` の記録に入れる。 */
export function loadMarks(store: Store, events: Events): void {
  for (const record of store.all()) record.transcript = events.mark(record.id);
}

/**
 * メッセージの記録の手がかりを書く人格。送り主と宛先の人格ごとに書く（リポジトリのない番号は、どちらの人格のリポジトリのものとしても結ぶ）。
 * どちらも den の外なら、持ち主のない手がかり。
 */
function talkRefsOwners(from: string | null, to: string | null): Array<string | null> {
  const owners = [...new Set([from, to].filter((persona): persona is string => persona !== null))];
  return owners.length ? owners : [null];
}

function rowOf(event: NewEvent): Row {
  const row: Row = { at: event.at, kind: event.kind, text: event.text, tags: JSON.stringify(event.tags), url: event.url ?? null };
  for (const column of DETAIL_COLUMNS) {
    if (column === "findings") row[column] = event.findings?.length ? JSON.stringify(event.findings) : null;
    else row[column] = event[column] ?? null;
  }
  return row;
}

/** 表の行の持ち主。 */
function ownerOf(row: Row): EventOwner {
  if (row.scope === "repo") return { persona: null, repo: String(row.repo) };
  if (row.scope === "den") return { persona: null, repo: null };
  return { persona: String(row.persona), repo: null };
}

/** 表の行を記録にする。null の列と `persona`・`repo` は外し、`tags` は配列に戻す。`scope` はリポジトリと全体の記録だけに付ける。 */
function eventOf(row: Row): PersonaEvent {
  const event: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row)) {
    if (value === null || column === "persona" || column === "repo" || (column === "scope" && value === "persona")) continue;
    if (column === "findings") {
      const findings = parseFindings(value);
      if (findings.length) event.findings = findings;
      continue;
    }
    event[column] = column === "tags" ? parseTags(value) : column === "flaggable" ? value === 1 : value;
  }
  return event as PersonaEvent;
}

/** `findings` の列（JSON）を、記録した指摘の並びに戻す。読めないもの、形に合わないものは外す。 */
function parseFindings(value: string | number): RecordedFinding[] {
  try {
    const rows: unknown = JSON.parse(String(value));
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (row): row is RecordedFinding => typeof row === "object" && row !== null && typeof row.ref === "string" && typeof row.summary === "string",
    );
  } catch {
    return [];
  }
}

function parseTags(value: string | number): string[] {
  try {
    const tags: unknown = JSON.parse(String(value));
    return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [];
  } catch {
    return [];
  }
}
