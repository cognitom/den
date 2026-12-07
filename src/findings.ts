/**
 * レビューの指摘を issue ごとに `den.db` の表 `review_findings` に持つ。リポジトリ（`owner/repo`。大文字と小文字は区別しない）と issue の番号で引く。
 * 指摘には、レビューした PR ごと（PR のない回は issue ごと）の通し番号 `mark` を振り、記号（a, b, c … z, aa, ab …）で指す。回（何回目のレビューか）をまたいでも続ける。
 * 指し方は `#<番号>-<記号>`。番号は PR（PR のない回は issue）。PR と issue の番号は GitHub で重ならないので、リポジトリの中で 1 つに決まる。
 * `seq` は issue ごとの通し番号で、行の鍵と回の中の並びに使う。den を起動し直しても残り、issue が閉じても消さない。
 */
import type { Database } from "bun:sqlite";
import { DenError } from "./errors.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS review_findings (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  round INTEGER NOT NULL,
  pr INTEGER,
  source TEXT NOT NULL,
  source_name TEXT,
  summary TEXT NOT NULL,
  scene TEXT,
  state TEXT NOT NULL,
  reason TEXT,
  split_to TEXT,
  at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  mark INTEGER,
  PRIMARY KEY (repo, issue, seq)
)`;

/** 回。指摘のない回も持つ。`at` はその回を初めて記録した時刻。 */
const ROUNDS_SCHEMA = `CREATE TABLE IF NOT EXISTS review_rounds (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  round INTEGER NOT NULL,
  pr INTEGER,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, issue, round)
)`;

/** 指摘を指す番号（PR か、PR のない回の issue）と記号の番号で引く。 */
const MARK_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS review_findings_mark ON review_findings (repo, coalesce(pr, issue), mark)";

/** 指摘の状態。未定・採用・見送り・直した・別 issue に。 */
export const FINDING_STATES = ["open", "accepted", "declined", "fixed", "split"] as const;
export type FindingState = (typeof FINDING_STATES)[number];

/** 指摘の出どころ。レビュースキル・人格・利用者。 */
export const FINDING_SOURCES = ["skill", "persona", "user"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];

/** 1 回に記録できる指摘の数。 */
export const FINDINGS_MAX = 100;
/** 要約の長さの上限（文字）。 */
export const SUMMARY_MAX = 300;
/** 起きる場面・理由・出どころの名前の長さの上限（文字）。 */
export const TEXT_MAX = 2000;

/** 記録する指摘。 */
export type NewFinding = { source: FindingSource; source_name: string | null; summary: string; scene: string | null };

/** 指摘の 1 件。`ref` は `#<番号>-<label>` の形（番号は PR か、PR のない回の issue）。 */
export type Finding = {
  label: string;
  ref: string;
  round: number;
  source: FindingSource;
  source_name: string | null;
  summary: string;
  scene: string | null;
  state: FindingState;
  reason: string | null;
  split_to: string | null;
  at: number;
  updated_at: number;
};

/** 回ごとのまとまり。`pr` はその回でレビューした PR の番号（なければ null）。`at` はその回で一番早く記録した時刻。 */
export type FindingRound = { round: number; pr: number | null; at: number; findings: Finding[] };

type Row = Omit<Finding, "label" | "ref"> & { issue: number; seq: number; pr: number | null; mark: number };

export class Findings {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    this.db.exec(MARK_INDEX);
    this.db.exec(ROUNDS_SCHEMA);
  }

  /**
   * 指摘を 1 つの回として記録し、記録した回の番号と PR と指摘を返す。`round` を省けば次の回（今までの一番大きい回の次。なければ 1）にする。
   * 付けるなら 1 から次の回までの整数（今までの回に足すか、次の回）。記号は回の PR の今までの指摘の続きから振る（回をまたいでも続ける）。PR のない回は issue の PR のない指摘の続きから。
   * `pr` は回でレビューした PR の番号。新しい回ならその回の PR にする（null なら PR のない回）。今までの回に足すときは、省けばその回の PR のままで、付けるならその回の PR と同じでなければ `invalid`。
   */
  record(
    repo: string,
    issue: number,
    round: number | null,
    pr: number | null,
    findings: readonly NewFinding[],
    at: number,
  ): { round: number; pr: number | null; findings: Finding[] } {
    return this.db.transaction(() => {
      const last = this.db.query("SELECT max(seq) AS seq FROM review_findings WHERE repo = $repo AND issue = $issue").get({ repo: key(repo), issue }) as { seq: number | null };
      const lastRound = (this.db.query("SELECT max(round) AS round FROM review_rounds WHERE repo = $repo AND issue = $issue").get({ repo: key(repo), issue }) as {
        round: number | null;
      }).round;
      const next = (lastRound ?? 0) + 1;
      if (round !== null && (round < 1 || round > next)) throw new DenError("invalid", `round は 1 から ${next} の整数です`);
      const target = round ?? next;
      let roundPr = pr;
      if (target < next) {
        if (findings.length === 0) throw new DenError("invalid", `findings が空の配列は新しい回のときだけです（回 ${target} はもうあります）`);
        const held = (this.db.query("SELECT pr FROM review_rounds WHERE repo = $repo AND issue = $issue AND round = $round").get({ repo: key(repo), issue, round: target }) as {
          pr: number | null;
        }).pr;
        if (pr !== null && pr !== held) throw new DenError("invalid", `回 ${target} の PR は ${held === null ? "ありません" : `#${held} です`}（pr: #${pr}）`);
        roundPr = held;
      } else {
        this.db.query("INSERT INTO review_rounds (repo, issue, round, pr, at) VALUES ($repo, $issue, $round, $pr, $at)").run({ repo: key(repo), issue, round: target, pr: roundPr, at });
      }
      const insert = this.db.query(
        `INSERT INTO review_findings (repo, issue, seq, round, pr, source, source_name, summary, scene, state, reason, split_to, at, updated_at, mark)
         VALUES ($repo, $issue, $seq, $round, $pr, $source, $source_name, $summary, $scene, 'open', NULL, NULL, $at, $at, $mark)`,
      );
      let seq = last.seq ?? 0;
      let mark = (this.db.query("SELECT coalesce(max(mark), 0) AS mark FROM review_findings WHERE repo = $repo AND coalesce(pr, issue) = $num").get({ repo: key(repo), num: roundPr ?? issue }) as {
        mark: number;
      }).mark;
      const rows: Row[] = [];
      for (const finding of findings) {
        seq++;
        mark++;
        insert.run({ repo: key(repo), issue, seq, round: target, pr: roundPr, source: finding.source, source_name: finding.source_name, summary: finding.summary, scene: finding.scene, at, mark });
        rows.push({ issue, seq, mark, round: target, pr: roundPr, ...finding, state: "open", reason: null, split_to: null, at, updated_at: at });
      }
      return { round: target, pr: roundPr, findings: rows.map(toFinding) };
    })();
  }

  /** issue の指摘を回の順に、回の中は記号の順に返す（指摘のない回も）。`pr` を付ければ、その PR の回だけ。 */
  list(repo: string, issue: number, pr: number | null = null): FindingRound[] {
    const where = `WHERE repo = $repo AND issue = $issue${pr === null ? "" : " AND pr = $pr"}`;
    const params: Record<string, string | number> = pr === null ? { repo: key(repo), issue } : { repo: key(repo), issue, pr };
    const heads = this.db.query(`SELECT round, pr, at FROM review_rounds ${where} ORDER BY round`).all(params) as Array<{ round: number; pr: number | null; at: number }>;
    const rounds = new Map<number, FindingRound>(heads.map((head) => [head.round, { ...head, findings: [] }]));
    const rows = this.db.query(`SELECT * FROM review_findings ${where} ORDER BY round, seq`).all(params) as Row[];
    for (const row of rows) {
      const round = rounds.get(row.round);
      if (!round) continue;
      round.at = Math.min(round.at, row.at);
      round.findings.push(toFinding(row));
    }
    return [...rounds.values()];
  }

  /** PR のすべての回（どの issue の回も）の指摘の記号（`#<PR>-<label>`）と状態。記号の順。マージの判定が、未定と指摘と採用があるかを見る。 */
  pullStates(repo: string, pr: number): Array<{ ref: string; state: FindingState }> {
    const rows = this.db.query("SELECT mark, state FROM review_findings WHERE repo = $repo AND pr = $pr ORDER BY mark").all({ repo: key(repo), pr }) as Array<{
      mark: number;
      state: FindingState;
    }>;
    return rows.map((row) => ({ ref: `#${pr}-${findingLabel(row.mark)}`, state: row.state }));
  }

  /**
   * `#<number>-<label>` の指摘の状態を替え、指摘のある issue と替えた後の指摘を返す。`number` は PR か、PR のない回の issue。
   * `reason` と `splitTo` は付けた値に置き換える（省けば消す）。見送りには理由が、別 issue には分けた先が要る。分けた先は別 issue のときだけ付けられる。
   * ない指摘は `not_found`。`check` は替える前に指摘のある issue で呼ぶ（投げれば替えない）。
   */
  set(
    repo: string,
    number: number,
    label: string,
    state: FindingState,
    reason: string | null,
    splitTo: string | null,
    at: number,
    check: (issue: number) => void = () => {},
  ): { issue: number; finding: Finding } {
    if (state === "declined" && reason === null) throw new DenError("invalid", "見送り（declined）には reason が要ります");
    if (state === "split" && splitTo === null) throw new DenError("invalid", "別 issue に（split）には split_to が要ります");
    if (state !== "split" && splitTo !== null) throw new DenError("invalid", "split_to は別 issue に（split）のときだけ付けます");
    return this.db.transaction(() => {
      const where = { repo: key(repo), num: number, mark: markOf(label) };
      const found = this.db.query("SELECT issue, seq FROM review_findings WHERE repo = $repo AND coalesce(pr, issue) = $num AND mark = $mark").get(where) as {
        issue: number;
        seq: number;
      } | null;
      if (found === null) throw new DenError("not_found", `#${number}-${label} の指摘はありません`);
      check(found.issue);
      const row = { repo: key(repo), issue: found.issue, seq: found.seq };
      this.db
        .query("UPDATE review_findings SET state = $state, reason = $reason, split_to = $split, updated_at = $at WHERE repo = $repo AND issue = $issue AND seq = $seq")
        .run({ ...row, state, reason, split: splitTo, at });
      return { issue: found.issue, finding: toFinding(this.db.query("SELECT * FROM review_findings WHERE repo = $repo AND issue = $issue AND seq = $seq").get(row) as Row) };
    })();
  }
}

/** 通し番号（1 から）を記号にする。1 は a、26 は z、27 は aa。 */
export function findingLabel(seq: number): string {
  let label = "";
  for (let n = seq; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(97 + ((n - 1) % 26)) + label;
  return label;
}

/** 記号を通し番号にする（`findingLabel` の逆）。 */
function markOf(label: string): number {
  let mark = 0;
  for (const char of label) mark = mark * 26 + (char.charCodeAt(0) - 96);
  return mark;
}

/**
 * 指摘の指し方（`#570-b`、`570-b`）から番号（PR か、PR のない回の issue）と記号を取り出す。形が違えば `invalid`。
 */
export function parseFindingRef(value: unknown): { number: number; label: string } {
  const match = typeof value === "string" ? /^#?([1-9]\d{0,14})-([a-z]{1,6})$/.exec(value.trim().toLowerCase()) : null;
  if (!match) throw new DenError("invalid", `finding は #<番号>-<記号>（#570-b。番号は PR か、PR のない回の issue）のパターンです: ${String(value)}`);
  return { number: Number(match[1]), label: match[2]! };
}

/** 記録する指摘の並びを確かめる。 */
export function newFindings(value: unknown): NewFinding[] {
  if (!Array.isArray(value) || value.length > FINDINGS_MAX) throw new DenError("invalid", `findings は 0 から ${FINDINGS_MAX} 件の配列です`);
  return value.map((item, index) => {
    if (typeof item !== "object" || item === null) throw new DenError("invalid", `findings[${index}] はオブジェクトです`);
    const row = item as Record<string, unknown>;
    if (!(FINDING_SOURCES as readonly unknown[]).includes(row.source)) throw new DenError("invalid", `findings[${index}].source は ${FINDING_SOURCES.join("・")} のどれかです`);
    const summary = requiredText(row.summary, `findings[${index}].summary`, SUMMARY_MAX);
    if (/[\r\n]/.test(summary)) throw new DenError("invalid", `findings[${index}].summary は一行です`);
    return {
      source: row.source as FindingSource,
      source_name: optionalText(row.source_name, `findings[${index}].source_name`),
      summary,
      scene: optionalText(row.scene, `findings[${index}].scene`),
    };
  });
}

/** 指摘の状態の引数を確かめる。 */
export function findingState(value: unknown): FindingState {
  if (!(FINDING_STATES as readonly unknown[]).includes(value)) throw new DenError("invalid", `state は ${FINDING_STATES.join("・")} のどれかです`);
  return value as FindingState;
}

/** 分けた先の issue（`#540` か `owner/repo#540`）。`text` は書いた形、`repo` は書いたリポジトリ（なければ null）。なければ null。 */
export function splitTarget(value: unknown): { text: string; repo: string | null; number: number } | null {
  if (value === undefined || value === null) return null;
  const match = typeof value === "string" ? /^([\w.-]+\/[\w.-]+)?#([1-9]\d{0,15})$/.exec(value.trim()) : null;
  if (!match) throw new DenError("invalid", "split_to は #<番号> か owner/repo#<番号> のパターンです");
  return { text: match[0], repo: match[1] ?? null, number: Number(match[2]) };
}

/** 任意の文字列。空白だけなら（null と省略も）null。 */
export function optionalText(value: unknown, name: string, max = TEXT_MAX): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new DenError("invalid", `${name} は文字列です`);
  const text = value.trim();
  if (text.length > max) throw new DenError("invalid", `${name} は ${max} 文字までです`);
  return text === "" ? null : text;
}

function requiredText(value: unknown, name: string, max: number): string {
  const text = optionalText(value, name, max);
  if (text === null) throw new DenError("invalid", `${name} は空でない文字列です`);
  return text;
}

function toFinding({ issue, pr, mark, ...row }: Row): Finding {
  const label = findingLabel(mark);
  return {
    label,
    ref: `#${pr ?? issue}-${label}`,
    round: row.round,
    source: row.source,
    source_name: row.source_name,
    summary: row.summary,
    scene: row.scene,
    state: row.state,
    reason: row.reason,
    split_to: row.split_to,
    at: row.at,
    updated_at: row.updated_at,
  };
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
