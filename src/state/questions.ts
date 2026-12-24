/**
 * 人格から利用者への質問・承認・連絡を `den.db` の表 `persona_questions` に持つ。番号は den 全体の通し番号で、`#q<番号>`（`#q12`）で指す。
 * 宛先は利用者だけ。種類（`kind`）は `question`（質問）・`approval`（承認。答えは「承認」の 1 つだけ）・`notice`（連絡。答えるものがない）・`account`（アカウント。den が Claude のサインインの期限を知らせる連絡）。
 * 状態は `waiting`（答えを待つ。連絡では利用者が片付けるまで残っている）・`answered`（答え済み）・`withdrawn`（取り下げ）。
 * コンソールから答えた答えとコンソールから取り下げたことは、連絡係で人格に届けるまで `delivered_at` を null にしておく（den を起動し直しても届け直す）。
 * 連絡の取り下げは人格に届けない（取り下げたときに `delivered_at` を埋める）。
 * 答え済みと取り下げは、記録の保持期間で消す（`prune`）。答えを待つ質問は消さない。
 */
import type { Database } from "bun:sqlite";
import { DenError } from "./errors.ts";
import { optionalText, TEXT_MAX } from "./findings.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS persona_questions (
  num INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT NOT NULL,
  text TEXT NOT NULL,
  choices TEXT NOT NULL,
  state TEXT NOT NULL,
  answer_choice TEXT,
  answer_text TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL,
  asked_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  answered_at INTEGER,
  delivered_at INTEGER,
  recommend INTEGER,
  kind TEXT NOT NULL DEFAULT 'question'
)`;

/** 種類。質問・承認・連絡・アカウント。アカウントは、den が Claude のサインインの期限を知らせる連絡（#1409）で、人格は登録しない（`ASK_KINDS`）。 */
export const QUESTION_KINDS = ["question", "approval", "notice", "account"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
/** 人格が `ask_question` で登録できる種類。 */
export const ASK_KINDS = ["question", "approval", "notice"] as const satisfies readonly QuestionKind[];

/** 答えるもののない種類（連絡とアカウント）。利用者が片付けるか、登録したものが取り下げるまで残る。 */
export const isNoticeKind = (kind: QuestionKind): boolean => kind === "notice" || kind === "account";

/** 承認の、ただ 1 つの選択肢。 */
export const APPROVE_CHOICE = "承認";

/** 返事を待つ種類（返事待ち・`needs` を決める）。連絡とアカウントは含めない。 */
const AWAITS_REPLY = "kind IN ('question', 'approval')";

/** コンソールから取り下げた質問の理由。 */
export const USER_WITHDRAWN_REASON = "利用者が取り下げた";

/**
 * まだ人格に届けていない、コンソールからの答えと取り下げ。人格が付けた答え・取り下げと、おいとまの取り下げは、付けたときに `delivered_at` を埋める
 * （前の den が埋めなかった取り下げの行は、マイグレーション `0002-question-delivered` が埋める）。
 */
const UNDELIVERED = "state != 'waiting' AND delivered_at IS NULL";

const PERSONA_INDEX = "CREATE INDEX IF NOT EXISTS persona_questions_persona ON persona_questions (persona, state)";

/** 質問の状態。答えを待つ・答え済み・取り下げ。 */
export const QUESTION_STATES = ["waiting", "answered", "withdrawn"] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];

/** 選択肢の数の上限。 */
export const CHOICES_MAX = 10;
/** 選択肢 1 つの長さの上限（文字）。 */
export const CHOICE_MAX = 300;
/** 質問の文・答えの文・取り下げの理由の長さの上限（文字）。 */
export const QUESTION_TEXT_MAX = TEXT_MAX;

/** 質問の 1 件。`id` は `#q<番号>`。`answer.choice` は選んだ選択肢の文（選んでいなければ null）。 */
export type Question = {
  id: string;
  persona: string;
  kind: QuestionKind;
  text: string;
  choices: string[];
  /** 人格が勧める選択肢の 1 始まりの番号（なければ null）。選択肢のない質問には付かない。 */
  recommend: number | null;
  state: QuestionState;
  answer: { choice: string | null; text: string | null } | null;
  reason: string | null;
  created_at: number;
  /** 登録か、最後に文・選択肢を聞き直した時刻。コンソールはログの位置をこれで決める（答え・取り下げでは変わらない）。 */
  asked_at: number;
  /** 最後に変わった時刻（聞き直し・答え・取り下げ）。 */
  updated_at: number;
  answered_at: number | null;
};

type Row = {
  num: number;
  persona: string;
  kind: QuestionKind;
  text: string;
  choices: string;
  recommend: number | null;
  state: QuestionState;
  answer_choice: string | null;
  answer_text: string | null;
  reason: string | null;
  created_at: number;
  asked_at: number;
  updated_at: number;
  answered_at: number | null;
  delivered_at: number | null;
};

export class Questions {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    this.db.exec(PERSONA_INDEX);
  }

  /**
   * 質問・承認・連絡を登録し、登録した 1 件を返す。`recommend` は勧める選択肢の 1 始まりの番号か null（`questionRecommend` で確かめたもの）。
   * 選択肢は `questionShape` でそろえたもの（承認は「承認」の 1 つ、連絡は空）。
   */
  ask(persona: string, text: string, choices: readonly string[], recommend: number | null, at: number, kind: QuestionKind = "question"): Question {
    const row = this.db
      .query(
        `INSERT INTO persona_questions (persona, kind, text, choices, recommend, state, created_at, asked_at, updated_at)
         VALUES ($persona, $kind, $text, $choices, $recommend, 'waiting', $at, $at, $at) RETURNING *`,
      )
      .get({ persona, kind, text, choices: JSON.stringify(choices), recommend, at }) as Row;
    return toQuestion(row);
  }

  /** 番号の質問。なければ `not_found`。 */
  get(num: number): Question {
    return toQuestion(this.row(num));
  }

  /** 番号の質問の人格。なければ `not_found`。 */
  personaOf(num: number): string {
    return this.row(num).persona;
  }

  /**
   * 答えを待つ自分の 1 件を、種類と文と選択肢と勧める選択肢を置き換えて聞き直す（`recommend` が null なら勧める選択肢を外す）。
   * `asked_at` と `updated_at` を今にする（ログの新しい位置に移る）。
   */
  update(num: number, persona: string, text: string, choices: readonly string[], recommend: number | null, at: number, kind: QuestionKind = "question"): Question {
    return this.change(num, persona, () => {
      this.db
        .query("UPDATE persona_questions SET kind = $kind, text = $text, choices = $choices, recommend = $recommend, asked_at = $at, updated_at = $at WHERE num = $num")
        .run({ num, kind, text, choices: JSON.stringify(choices), recommend, at });
    });
  }

  /**
   * 答えを待つ質問を答え済みにする。`choice` は選択肢の文か 1 始まりの番号（省けば null）、`text` は自由な文。どちらかは要る。
   * `delivered` は人格に届けたか（チャットで答えて人格が付けたなら true、コンソールから答えたなら false で、連絡係で届けたら `markDelivered`）。
   * `persona` を付ければ、その人格の質問でなければ `conflict`。
   */
  answer(num: number, persona: string | null, choice: string | number | null, text: string | null, delivered: boolean, at: number): Question {
    if (choice === null && text === null) throw new DenError("invalid", "choice か text のどちらかが要ります");
    return this.change(num, persona, (row) => {
      if (isNoticeKind(row.kind)) throw new DenError("invalid", `#q${num} は${row.kind === "account" ? "アカウントの通知" : "連絡"}なので、答えるものがありません`);
      // 承認は「承認」を選んだときだけ答え済みにする（断られた承認と見分けられるように。断られたら取り下げる）
      if (row.kind === "approval" && choice === null) throw new DenError("invalid", `#q${num} は承認なので、choice（1 か「承認」）が要ります。断られたら取り下げてください`);
      const choices = JSON.parse(row.choices) as string[];
      let picked: string | null = null;
      if (typeof choice === "number") {
        if (choice < 1 || choice > choices.length) throw new DenError("invalid", choices.length === 0 ? `#q${num} には選択肢がありません` : `choice は 1 から ${choices.length} の番号か、選択肢の文です`);
        picked = choices[choice - 1]!;
      } else if (typeof choice === "string") {
        if (!choices.includes(choice)) throw new DenError("invalid", `#q${num} の選択肢にない文です: ${choice}`);
        picked = choice;
      }
      this.db
        .query(
          "UPDATE persona_questions SET state = 'answered', answer_choice = $choice, answer_text = $text, answered_at = $at, updated_at = $at, delivered_at = $delivered WHERE num = $num",
        )
        .run({ num, choice: picked, text, at, delivered: delivered ? at : null });
    });
  }

  /** 答えを待つ自分の質問を取り下げる。理由が要る。 */
  withdraw(num: number, persona: string, reason: string, at: number): Question {
    return this.change(num, persona, () => {
      this.db.query("UPDATE persona_questions SET state = 'withdrawn', reason = $reason, updated_at = $at, delivered_at = $at WHERE num = $num").run({ num, reason, at });
    });
  }

  /**
   * コンソールから、答えを待つ 1 件を利用者が取り下げる（理由は `USER_WITHDRAWN_REASON`）。連絡係で人格に届けたら `markDelivered`。
   * 連絡の取り下げ（片付け）は人格に届けないので、届けたことにしておく。
   */
  withdrawByUser(num: number, at: number): Question {
    return this.change(num, null, (row) => {
      this.db
        .query("UPDATE persona_questions SET state = 'withdrawn', reason = $reason, updated_at = $at, delivered_at = $delivered WHERE num = $num")
        .run({ num, reason: USER_WITHDRAWN_REASON, at, delivered: isNoticeKind(row.kind) ? at : null });
    });
  }

  /**
   * おいとました人格の、答えを待つ質問と承認を `reason` を付けて取り下げ（届けない）、まだ届けていない答えと取り下げは届けたことにする（もう届けない）。替えた数を返す。
   * 連絡は利用者に見てほしいことなので、取り下げずに `heir`（リポジトリのメイン）に付け替えて残す（コンソールでメインの連絡として出て、利用者が片付けるまで残る）。
   * `heir` が null（メインがいない）なら、連絡もほかと同じく取り下げる（一覧にいない人格の連絡は、コンソールから片付けられないため）。
   */
  retirePersona(persona: string, reason: string, at: number, heir: string | null = null): number {
    return this.db.transaction(() => {
      const dropped = this.db.query(`UPDATE persona_questions SET delivered_at = $at WHERE persona = $persona AND ${UNDELIVERED}`).run({ persona, at }).changes;
      const moved =
        heir === null
          ? 0
          : this.db.query("UPDATE persona_questions SET persona = $heir, updated_at = $at WHERE persona = $persona AND state = 'waiting' AND kind IN ('notice', 'account')").run({ persona, heir, at }).changes;
      const withdrawn = this.db
        .query("UPDATE persona_questions SET state = 'withdrawn', reason = $reason, updated_at = $at, delivered_at = $at WHERE persona = $persona AND state = 'waiting'")
        .run({ persona, reason, at }).changes;
      return withdrawn + dropped + moved;
    })();
  }

  /** コンソールから答えた答えか、コンソールから取り下げたことを人格に届けたことにする。 */
  markDelivered(num: number, at: number): void {
    this.db.query(`UPDATE persona_questions SET delivered_at = $at WHERE num = $num AND ${UNDELIVERED}`).run({ num, at });
  }

  /** コンソールから答えたか取り下げて、まだ人格に届けていない質問（番号の順）。 */
  undelivered(): Question[] {
    return (this.db.query(`SELECT * FROM persona_questions WHERE ${UNDELIVERED} ORDER BY num`).all() as Row[]).map(toQuestion);
  }

  /** 人格たちの質問を番号の順に返す。`waitingOnly` なら答えを待つものだけ。 */
  list(personas: readonly string[], waitingOnly = false): Question[] {
    if (personas.length === 0) return [];
    const marks = personas.map((_, index) => `$p${index}`).join(", ");
    const params = Object.fromEntries(personas.map((persona, index) => [`p${index}`, persona]));
    const rows = this.db
      .query(`SELECT * FROM persona_questions WHERE persona IN (${marks})${waitingOnly ? " AND state = 'waiting'" : ""} ORDER BY num`)
      .all(params) as Row[];
    return rows.map(toQuestion);
  }

  /** 全人格の答えを待つ質問・承認・連絡の番号（小さい順）。 */
  waitingNums(): number[] {
    return (this.db.query("SELECT num FROM persona_questions WHERE state = 'waiting' ORDER BY num").all() as { num: number }[]).map((row) => row.num);
  }

  /** 人格の答えを待つ質問と承認のうち（連絡は含めない）、一番新しい（最後に聞いた `asked_at` の、同じなら番号の大きい）もの。なければ null。 */
  latestWaiting(persona: string): Question | null {
    const row = this.db
      .query(`SELECT * FROM persona_questions WHERE persona = $persona AND state = 'waiting' AND ${AWAITS_REPLY} ORDER BY asked_at DESC, num DESC LIMIT 1`)
      .get({ persona }) as Row | null;
    return row === null ? null : toQuestion(row);
  }

  /** 答え済みと取り下げのうち、`cutoff` より前に替えたものを消し、消した数を返す。届けていない答えと取り下げは残す。 */
  prune(cutoff: number): number {
    return this.db.query("DELETE FROM persona_questions WHERE state != 'waiting' AND updated_at < $cutoff AND delivered_at IS NOT NULL").run({ cutoff }).changes;
  }

  private row(num: number): Row {
    const row = this.db.query("SELECT * FROM persona_questions WHERE num = $num").get({ num }) as Row | null;
    if (row === null) throw new DenError("not_found", `#q${num} の質問はありません`);
    return row;
  }

  /** 答えを待つ質問を替え、替えた後の 1 件を返す。`persona` を付ければ、その人格の質問でなければ `conflict`。答え済み・取り下げは `conflict`。 */
  private change(num: number, persona: string | null, apply: (row: Row) => void): Question {
    return this.db.transaction(() => {
      const row = this.row(num);
      if (persona !== null && row.persona !== persona) throw new DenError("conflict", `#q${num} はほかの人格の質問です`);
      if (row.state !== "waiting") throw new DenError("conflict", `#q${num} は${row.state === "answered" ? "答え済み" : "取り下げ済み"}です`);
      apply(row);
      return toQuestion(this.row(num));
    })();
  }
}

/** 質問の指し方（`#q12`、`q12`）から番号を取り出す。形が違えば `invalid`。 */
export function parseQuestionRef(value: unknown): number {
  const match = typeof value === "string" ? /^#?q([1-9]\d{0,14})$/i.exec(value.trim()) : null;
  if (!match) throw new DenError("invalid", `question は #q<番号>（#q12）のパターンです: ${String(value)}`);
  return Number(match[1]);
}

/** 質問の文。空でない文字列。 */
export function questionText(value: unknown, name = "text"): string {
  const text = optionalText(value, name, QUESTION_TEXT_MAX);
  if (text === null) throw new DenError("invalid", `${name} は空でない文字列です`);
  return text;
}

/** 選択肢の並び。省けば（null も）空。一行の文字列で、重ならないこと。 */
export function questionChoices(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > CHOICES_MAX) throw new DenError("invalid", `choices は ${CHOICES_MAX} 件までの文字列の配列です`);
  const choices = value.map((item, index) => {
    const text = optionalText(item, `choices[${index}]`, CHOICE_MAX);
    if (text === null) throw new DenError("invalid", `choices[${index}] は空でない文字列です`);
    if (/[\r\n]/.test(text)) throw new DenError("invalid", `choices[${index}] は一行です`);
    return text;
  });
  if (new Set(choices).size !== choices.length) throw new DenError("invalid", "choices に同じ文があります");
  return choices;
}

/**
 * 勧める選択肢の引数。`choices`（`questionChoices` で確かめたもの）の 1 始まりの番号。省けば（null も）null。
 * 選択肢のない質問に付けたら `invalid`。
 */
export function questionRecommend(value: unknown, choices: readonly string[]): number | null {
  if (value === undefined || value === null) return null;
  if (choices.length === 0) throw new DenError("invalid", "選択肢のない質問には recommend を付けられません");
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > choices.length) {
    throw new DenError("invalid", `recommend は 1 から ${choices.length} の番号です`);
  }
  return value;
}

/** 人格が登録する種類（`kind`）の引数。省けば（null も）質問。アカウントは den だけが登録するので受けない。 */
export function questionKind(value: unknown): QuestionKind {
  if (value === undefined || value === null) return "question";
  if (typeof value === "string" && (ASK_KINDS as readonly string[]).includes(value)) return value as QuestionKind;
  throw new DenError("invalid", `kind は ${ASK_KINDS.join("・")} のどれかです`);
}

/**
 * 種類ごとの選択肢。質問は `choices` のまま。承認は「承認」の 1 つ、連絡は空で、どちらも `choices` と `recommend` を付けたら `invalid`。
 * `choices` は `questionChoices` で確かめたもの、`recommend` は省いたかどうかだけを見る生の引数。
 */
export function kindChoices(kind: QuestionKind, choices: readonly string[], recommend: unknown): string[] {
  if (kind === "question") return [...choices];
  const name = kind === "approval" ? "承認" : "連絡";
  if (choices.length > 0) throw new DenError("invalid", `${name}には choices を付けられません`);
  if (recommend !== undefined && recommend !== null) throw new DenError("invalid", `${name}には recommend を付けられません`);
  return kind === "approval" ? [APPROVE_CHOICE] : [];
}

/** 答えの選択肢の引数。選択肢の文か 1 始まりの番号。省けば（null も）null。 */
export function answerChoice(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new DenError("invalid", "choice は選択肢の文か 1 始まりの番号です");
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw new DenError("invalid", "choice は選択肢の文か 1 始まりの番号です");
}

function toQuestion(row: Row): Question {
  return {
    id: `#q${row.num}`,
    persona: row.persona,
    kind: row.kind ?? "question",
    text: row.text,
    choices: JSON.parse(row.choices) as string[],
    recommend: row.recommend ?? null,
    state: row.state,
    answer: row.state === "answered" ? { choice: row.answer_choice, text: row.answer_text } : null,
    reason: row.reason,
    created_at: row.created_at,
    asked_at: row.asked_at,
    updated_at: row.updated_at,
    answered_at: row.answered_at,
  };
}
