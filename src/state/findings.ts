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
  pre_existing INTEGER NOT NULL DEFAULT 0,
  source_url TEXT,
  PRIMARY KEY (repo, issue, seq)
)`;

/** GitHub のレビューから取り込んだ指摘は、元の URL でリポジトリの中の 1 件に決まる。同じものを 2 度取り込まない。 */
const SOURCE_URL_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS review_findings_source_url ON review_findings (repo, source_url) WHERE source_url IS NOT NULL";

/**
 * 回。指摘のない回も持つ。`at` はその回を初めて記録した時刻。
 * `recorded_by` と `recorded_at` は、その回を初めて記録した人格と、その `record_findings` の呼び出しをトランスクリプトに書いた時刻（den がトランスクリプトから付ける。den のツールは呼んだセッションを知らない）。
 * スキルの引数は、この 2 つで、その人格のレビューのスキルの呼び出しの記録から引く。
 */
const ROUNDS_SCHEMA = `CREATE TABLE IF NOT EXISTS review_rounds (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  round INTEGER NOT NULL,
  pr INTEGER,
  at INTEGER NOT NULL,
  recorded_by TEXT,
  recorded_at INTEGER,
  PRIMARY KEY (repo, issue, round)
)`;

/**
 * 回に取り込んだ、GitHub の本文のない Approve。指摘にはせず、回の側に持つ（マージの判定のレビューに数えるため）。`url` はそのレビューの URL で、リポジトリの中の 1 件に決まる。
 * `account` は出したアカウント（消えたアカウントなら null）。
 */
const APPROVALS_SCHEMA = `CREATE TABLE IF NOT EXISTS review_approvals (
  repo TEXT NOT NULL,
  url TEXT NOT NULL,
  issue INTEGER NOT NULL,
  round INTEGER NOT NULL,
  pr INTEGER NOT NULL,
  account TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, url)
)`;

/** スキルの回（スキルの指摘があるか、指摘のない回）。回の表を `r` として使う。 */
const SKILL_ROUND = `(NOT EXISTS (SELECT 1 FROM review_findings f WHERE f.repo = r.repo AND f.issue = r.issue AND f.round = r.round)
  OR EXISTS (SELECT 1 FROM review_findings f WHERE f.repo = r.repo AND f.issue = r.issue AND f.round = r.round AND f.source = 'skill'))`;

/** 指摘を指す番号（PR か、PR のない回の issue）と記号の番号で引く。 */
const MARK_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS review_findings_mark ON review_findings (repo, coalesce(pr, issue), mark)";

/** 指摘の状態。未定・採用・見送り・直した・別 issue に。 */
export const FINDING_STATES = ["open", "accepted", "declined", "fixed", "split"] as const;
export type FindingState = (typeof FINDING_STATES)[number];

/**
 * 指摘の出どころ。レビュースキル・人格・利用者・ほかのエージェント（人格ではない Claude のセッション。`source_name` に名前か URL が要る）・GitHub のレビュー。
 * GitHub のレビューの指摘は、den が GitHub から取り込むだけで、`record_findings` では記録できない（`RECORD_SOURCES`）。`source_name` に書いたアカウント、`source_url` に元の URL を持つ。
 */
export const FINDING_SOURCES = ["skill", "persona", "user", "agent", "github"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];

/** `record_findings` で記録できる出どころ。 */
export const RECORD_SOURCES = ["skill", "persona", "user", "agent"] as const satisfies readonly FindingSource[];

/** マージの判定がレビューとして数える出どころ。利用者とほかのエージェントの指摘は数えない。 */
const REVIEWER_SOURCES: ReadonlySet<FindingSource> = new Set(["skill", "persona"]);

/** 1 回に記録できる指摘の数。 */
export const FINDINGS_MAX = 100;
/** 要約の長さの上限（文字）。 */
export const SUMMARY_MAX = 300;
/** 起きる場面・理由・出どころの名前の長さの上限（文字）。 */
export const TEXT_MAX = 2000;

/** 記録する指摘。`pre_existing` は、その PR の変更より前からある不具合の指摘か。`source_url` は GitHub のレビューの指摘の元の URL（ほかは省く）。 */
export type NewFinding = { source: FindingSource; source_name: string | null; source_url?: string | null; summary: string; scene: string | null; pre_existing: boolean };

/** GitHub のレビューから取り込む 1 件。`url` は元の URL、`account` は書いたアカウント（消えたアカウントなら null）。 */
export type GithubFinding = { url: string; account: string | null; summary: string; scene: string | null };

/** 指摘の 1 件。`ref` は `#<番号>-<label>` の形（番号は PR か、PR のない回の issue）。`source_url` は GitHub のレビューの指摘の元の URL（ほかは null）。 */
export type Finding = {
  label: string;
  ref: string;
  round: number;
  source: FindingSource;
  source_name: string | null;
  source_url: string | null;
  summary: string;
  scene: string | null;
  pre_existing: boolean;
  state: FindingState;
  reason: string | null;
  split_to: string | null;
  at: number;
  updated_at: number;
};

/**
 * 回ごとのまとまり。`pr` はその回でレビューした PR の番号（なければ null）。`at` はその回で一番早く記録した時刻。
 * `skill_args` は、その回の元になったレビューのスキルの呼び出しの引数（`high 85 --include-nits` など。スキルの回でなければ null）。
 */
export type FindingRound = { round: number; pr: number | null; at: number; skill_args: string | null; approvals: GithubApproval[]; findings: Finding[] };

/** 回に取り込んだ GitHub の本文のない Approve。`account` は出したアカウント（消えたアカウントなら null）、`url` はそのレビューの URL。 */
export type GithubApproval = { account: string | null; url: string };

/**
 * スキルの回の引数を引く範囲。`persona` が回を記録した人格、`pr` が回の PR。その人格（とそのサブエージェント）が、その PR を対象に、
 * `after`（その人格のその PR の前のスキルの回を記録した時刻。なければ null）より後、`until`（この回を記録した時刻）まででした、一番新しい呼び出しの引数を使う。
 */
export type SkillWindow = { pr: number; persona: string; after: number | null; until: number };

type Row = Omit<Finding, "label" | "ref" | "pre_existing"> & { issue: number; seq: number; pr: number | null; mark: number; pre_existing: number };

export class Findings {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    this.db.exec(MARK_INDEX);
    this.db.exec(SOURCE_URL_INDEX);
    this.db.exec(ROUNDS_SCHEMA);
    this.db.exec(APPROVALS_SCHEMA);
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
        `INSERT INTO review_findings (repo, issue, seq, round, pr, source, source_name, source_url, summary, scene, pre_existing, state, reason, split_to, at, updated_at, mark)
         VALUES ($repo, $issue, $seq, $round, $pr, $source, $source_name, $source_url, $summary, $scene, $pre_existing, 'open', NULL, NULL, $at, $at, $mark)`,
      );
      let seq = last.seq ?? 0;
      let mark = (this.db.query("SELECT coalesce(max(mark), 0) AS mark FROM review_findings WHERE repo = $repo AND coalesce(pr, issue) = $num").get({ repo: key(repo), num: roundPr ?? issue }) as {
        mark: number;
      }).mark;
      const rows: Row[] = [];
      for (const finding of findings) {
        seq++;
        mark++;
        const preExisting = finding.pre_existing ? 1 : 0;
        const sourceUrl = finding.source_url ?? null;
        insert.run({
          repo: key(repo),
          issue,
          seq,
          round: target,
          pr: roundPr,
          source: finding.source,
          source_name: finding.source_name,
          source_url: sourceUrl,
          summary: finding.summary,
          scene: finding.scene,
          pre_existing: preExisting,
          at,
          mark,
        });
        rows.push({ issue, seq, mark, round: target, pr: roundPr, ...finding, source_url: sourceUrl, pre_existing: preExisting, state: "open", reason: null, split_to: null, at, updated_at: at });
      }
      return { round: target, pr: roundPr, findings: rows.map(toFinding) };
    })();
  }

  /**
   * GitHub のレビューの指摘と本文のない Approve のうち、まだ取り込んでいないもの（元の URL がリポジトリにないもの）を、PR `pr` の新しい回として記録する。
   * 指摘の出どころは `github`、名前は書いたアカウント。Approve は指摘にせず、その回に含める（指摘がなければ、指摘のない回になる）。取り込むものがなければ回を作らずに null。
   */
  importGithub(
    repo: string,
    issue: number,
    pr: number,
    items: readonly GithubFinding[],
    approvals: readonly GithubApproval[],
    at: number,
  ): { round: number; pr: number | null; findings: Finding[]; approvals: GithubApproval[] } | null {
    return this.db.transaction(() => {
      const fresh = unseen(items, this.db.query("SELECT 1 FROM review_findings WHERE repo = $repo AND source_url = $url"), repo);
      const approved = unseen(approvals, this.db.query("SELECT 1 FROM review_approvals WHERE repo = $repo AND url = $url"), repo);
      if (fresh.length === 0 && approved.length === 0) return null;
      const rows = fresh.map((item): NewFinding => ({ source: "github", source_name: item.account, source_url: item.url, summary: item.summary, scene: item.scene, pre_existing: false }));
      const recorded = this.record(repo, issue, null, pr, rows, at);
      const insert = this.db.query("INSERT INTO review_approvals (repo, url, issue, round, pr, account, at) VALUES ($repo, $url, $issue, $round, $pr, $account, $at)");
      for (const approval of approved) insert.run({ repo: key(repo), url: approval.url, issue, round: recorded.round, pr, account: approval.account, at });
      return { ...recorded, approvals: approved.map(({ account, url }) => ({ account, url })) };
    })();
  }

  /**
   * PR の回に、PR の作成者 `author` でないアカウントの GitHub のレビュー（指摘か本文のない Approve）を取り込んだか（どの issue の回も）。
   * 作成者が分からなければ、どれも作成者でないとは言えないので false。
   */
  githubReviewed(repo: string, pr: number, author: string | null): boolean {
    if (author === null) return false;
    const rows = this.db
      .query("SELECT source_name AS account FROM review_findings WHERE repo = $repo AND pr = $pr AND source = 'github' UNION SELECT account FROM review_approvals WHERE repo = $repo AND pr = $pr")
      .all({ repo: key(repo), pr }) as Array<{ account: string | null }>;
    return rows.some((row) => row.account !== null && row.account.toLowerCase() !== author.toLowerCase());
  }

  /**
   * issue の指摘を回の順に、回の中は記号の順に返す（指摘のない回も）。`pr` を付ければ、その PR の回だけ。
   * `skillArgs` は、スキルの回（PR があり、記録した人格が分かるもの）の引数を、引く範囲から返す。省けば引数はどれも null。
   */
  list(repo: string, issue: number, pr: number | null = null, skillArgs: (window: SkillWindow) => string | null = () => null): FindingRound[] {
    const where = `WHERE repo = $repo AND issue = $issue${pr === null ? "" : " AND pr = $pr"}`;
    const params: Record<string, string | number> = pr === null ? { repo: key(repo), issue } : { repo: key(repo), issue, pr };
    const roundWhere = `WHERE r.repo = $repo AND r.issue = $issue${pr === null ? "" : " AND r.pr = $pr"}`;
    const heads = this.db.query(`SELECT r.round, r.pr, r.at, r.recorded_by, r.recorded_at, ${SKILL_ROUND} AS skill FROM review_rounds r ${roundWhere} ORDER BY r.round`).all(params) as Array<{
      round: number;
      pr: number | null;
      at: number;
      recorded_by: string | null;
      recorded_at: number | null;
      skill: number;
    }>;
    // その人格のその PR の前のスキルの回（どの issue の回も）を記録した時刻。前の回の後に呼んだものだけを、この回の呼び出しにする
    const before = this.db.query(
      `SELECT max(r.recorded_at) AS at FROM review_rounds r WHERE r.repo = $repo AND r.pr = $pr AND r.recorded_by = $persona AND r.recorded_at < $until AND ${SKILL_ROUND}`,
    );
    const argsOf = (head: (typeof heads)[number]): string | null => {
      if (head.pr === null || head.recorded_by === null || head.recorded_at === null || head.skill === 0) return null;
      const after = (before.get({ repo: key(repo), pr: head.pr, persona: head.recorded_by, until: head.recorded_at }) as { at: number | null }).at;
      return skillArgs({ pr: head.pr, persona: head.recorded_by, after, until: head.recorded_at });
    };
    const rounds = new Map<number, FindingRound>(heads.map((head) => [head.round, { round: head.round, pr: head.pr, at: head.at, skill_args: argsOf(head), approvals: [], findings: [] }]));
    const approvals = this.db.query(`SELECT round, account, url FROM review_approvals ${where} ORDER BY round, rowid`).all(params) as Array<GithubApproval & { round: number }>;
    for (const { round, account, url } of approvals) rounds.get(round)?.approvals.push({ account, url });
    const rows = this.db.query(`SELECT * FROM review_findings ${where} ORDER BY round, seq`).all(params) as Row[];
    for (const row of rows) {
      const round = rounds.get(row.round);
      if (!round) continue;
      round.at = Math.min(round.at, row.at);
      round.findings.push(toFinding(row));
    }
    return [...rounds.values()];
  }

  /** PR のすべての回（どの issue の回も）の指摘の記号（`#<PR>-<label>`）と状態と、前からある不具合の指摘か。記号の順。マージの判定が、未定と指摘と採用があるかを見る。 */
  pullStates(repo: string, pr: number): Array<{ ref: string; state: FindingState; pre_existing: boolean }> {
    const rows = this.db.query("SELECT mark, state, pre_existing FROM review_findings WHERE repo = $repo AND pr = $pr ORDER BY mark").all({ repo: key(repo), pr }) as Array<{
      mark: number;
      state: FindingState;
      pre_existing: number;
    }>;
    return rows.map((row) => ({ ref: `#${pr}-${findingLabel(row.mark)}`, state: row.state, pre_existing: row.pre_existing !== 0 }));
  }

  /**
   * 指し方（`#<番号>-<記号>`）の指摘に、マージの判定がレビューとして数える出どころ（スキルか人格）のものがあるか。
   * 利用者とほかのエージェントの指摘しかない回を、人格のレビューに数えないために見る。ない指摘と読めない指し方は飛ばす。
   */
  hasReviewerSource(repo: string, refs: readonly string[]): boolean {
    const query = this.db.query("SELECT source FROM review_findings WHERE repo = $repo AND coalesce(pr, issue) = $num AND mark = $mark");
    return refs.some((text) => {
      const match = /^#([1-9]\d{0,14})-([a-z]{1,6})$/.exec(text);
      if (!match) return false;
      const row = query.get({ repo: key(repo), num: Number(match[1]), mark: markOf(match[2]!) }) as { source: FindingSource } | null;
      return row !== null && REVIEWER_SOURCES.has(row.source);
    });
  }

  /**
   * 人格が issue の回を記録したことを、トランスクリプトから付ける（`at` はその `record_findings` の呼び出しの時刻）。回を一番早く記録した人格を残す
   * （人格のトランスクリプトを読む順によらず、前の回に足した後の記録では替えない）。付けたら true。ない回と、替えなかった回は false。
   */
  noteRecorder(repo: string, issue: number, round: number, persona: string, at: number): boolean {
    const result = this.db
      .query(
        "UPDATE review_rounds SET recorded_by = $persona, recorded_at = $at WHERE repo = $repo AND issue = $issue AND round = $round AND (recorded_at IS NULL OR recorded_at > $at)",
      )
      .run({ repo: key(repo), issue, round, persona, at });
    return result.changes > 0;
  }

  /** 人格が、`at` 以後に PR の回を記録したか（トランスクリプトから付けたもの）。後から読んだ呼び出しで、記録済みの回の引数が替わるかを見る。 */
  recordedSince(repo: string, pr: number, persona: string, at: number): boolean {
    return this.db.query("SELECT 1 FROM review_rounds WHERE repo = $repo AND pr = $pr AND recorded_by = $persona AND recorded_at >= $at").get({ repo: key(repo), pr, persona, at }) !== null;
  }

  /** `#<number>-<label>` の指摘と、指摘のある issue と、回の PR（なければ null）と、その回を記録した人格（分からなければ null）。ない指摘は null。 */
  get(repo: string, number: number, label: string): { issue: number; pr: number | null; finding: Finding; recorded_by: string | null } | null {
    const row = this.db
      .query(
        "SELECT f.*, r.recorded_by FROM review_findings f LEFT JOIN review_rounds r ON r.repo = f.repo AND r.issue = f.issue AND r.round = f.round WHERE f.repo = $repo AND coalesce(f.pr, f.issue) = $num AND f.mark = $mark",
      )
      .get({ repo: key(repo), num: number, mark: markOf(label) }) as (Row & { recorded_by: string | null }) | null;
    if (row === null) return null;
    const { recorded_by, ...rest } = row;
    return { issue: row.issue, pr: row.pr, finding: toFinding(rest), recorded_by };
  }

  /**
   * `#<number>-<label>` の指摘の状態を替え、指摘のある issue と替えた後の指摘を返す。`number` は PR か、PR のない回の issue。
   * `reason` と `splitTo` は付けた値に置き換える（省けば消す）。見送りには理由が、別 issue には分けた先が要る。分けた先は別 issue のときだけ付けられる。
   * ない指摘は `not_found`。`check` は替える前に指摘のある issue で呼ぶ（投げれば替えない）。
   * `pendingSplit` なら、分けた先のない別 issue にできる（コンソールで見送りから別イシューに替え、人格が issue を立てて分けた先を入れるまで。#1443）。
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
    pendingSplit = false,
  ): { issue: number; finding: Finding } {
    if (state === "declined" && reason === null) throw new DenError("invalid", "見送り（declined）には reason が要ります");
    if (state === "split" && splitTo === null && !pendingSplit) throw new DenError("invalid", "別 issue に（split）には split_to が要ります");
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

/** `items` のうち、URL が重ならず、`held`（`$repo` と `$url` で引く）にないもの。 */
function unseen<T extends { url: string }>(items: readonly T[], held: { get: (params: { repo: string; url: string }) => unknown }, repo: string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.url)) return false;
    seen.add(item.url);
    return held.get({ repo: key(repo), url: item.url }) === null;
  });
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
    // GitHub のレビューの指摘は、den が GitHub から取り込んだものだけにする（マージの判定のレビューに数えるため）
    if (!(RECORD_SOURCES as readonly unknown[]).includes(row.source)) throw new DenError("invalid", `findings[${index}].source は ${RECORD_SOURCES.join("・")} のどれかです`);
    const sourceName = optionalText(row.source_name, `findings[${index}].source_name`);
    if (row.source === "agent" && sourceName === null) throw new DenError("invalid", `findings[${index}].source が agent のときは、source_name にエージェントの名前か URL が要ります`);
    const summary = requiredText(row.summary, `findings[${index}].summary`, SUMMARY_MAX);
    if (/[\r\n]/.test(summary)) throw new DenError("invalid", `findings[${index}].summary は一行です`);
    if (row.pre_existing !== undefined && row.pre_existing !== null && typeof row.pre_existing !== "boolean") throw new DenError("invalid", `findings[${index}].pre_existing は真偽値です`);
    return {
      source: row.source as FindingSource,
      source_name: sourceName,
      summary,
      scene: optionalText(row.scene, `findings[${index}].scene`),
      pre_existing: row.pre_existing === true,
    };
  });
}

/**
 * GitHub のレビューの 1 件を、取り込む指摘にする。要約は `reviewSummary`（`SUMMARY_MAX` 文字まで）、起きる場面は行ごとの指摘のファイルと行を頭に付けた本文（`TEXT_MAX` 文字まで）。
 * 本文は GitHub の Markdown のまま。
 */
export function githubFinding(item: { url: string; account: string | null; body: string; path: string | null; line: number | null }): GithubFinding {
  const first = reviewSummary(item.body);
  const place = item.path === null ? null : item.line === null ? item.path : `${item.path}:${item.line}`;
  const scene = place === null ? item.body : `${place}\n${item.body}`;
  return { url: item.url, account: item.account, summary: clip(first, SUMMARY_MAX), scene: clip(scene, TEXT_MAX) };
}

/**
 * GitHub のレビューの本文（Markdown）から要約にする 1 行。コードフェンスの行、HTML のコメント、文字も数字もない行（`---`・`>` など Markdown の記号だけの行）を飛ばした最初の行。
 * コードフェンスの中の行（```suggestion の書き換えの案など）は、外に行がないときだけ使う。どれもなければ、最初の空でない行。
 */
export function reviewSummary(body: string): string {
  const outside: string[] = [];
  const inside: string[] = [];
  let fence = false;
  let comment = false;
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    // HTML のコメントを除く（行をまたぐものも）
    let text = "";
    let rest = line;
    while (rest !== "") {
      const mark = comment ? rest.indexOf("-->") : rest.indexOf("<!--");
      if (mark < 0) {
        if (!comment) text += rest;
        break;
      }
      if (!comment) text += rest.slice(0, mark);
      rest = rest.slice(mark + (comment ? 3 : 4));
      comment = !comment;
    }
    text = text.trim();
    if (/^(```|~~~)/.test(text)) {
      fence = !fence;
      continue;
    }
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    (fence ? inside : outside).push(text);
  }
  return outside[0] ?? inside[0] ?? lines.map((line) => line.trim()).find((line) => line !== "") ?? "";
}

/** `max` 文字までに切る。切ったら末尾を `…` にする。 */
function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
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
    source_url: row.source_url ?? null,
    summary: row.summary,
    scene: row.scene,
    pre_existing: row.pre_existing !== 0,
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
