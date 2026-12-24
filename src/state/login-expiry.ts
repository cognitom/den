/**
 * Claude のサインインの期限（#1407）。プロファイルごとに `claude auth status --json` を読み、期限が `LOGIN_WARN_MS` を切ったか切れていたら、
 * サポートの名前のアカウントの通知（`account`）で知らせる（`SigninDesk`。入り直すのはコンソールの「サインイン」の画面。`signin.ts`）。知らせたことは段階（もうすぐ切れる・切れた）ごとに `den.db` の表 `login_notices` に持ち、
 * 同じ期限のうちは同じ段階で重ねて知らせない（den を起動し直しても）。もうすぐ切れると知らせた後に切れたら、もう 1 回知らせる。
 * 入り直したかは期限で見分ける。知らせたときと期限が違うか、知らせなくてよくなれば（期限を返さないサインインもある）、古い連絡を取り下げて記録を消し、新しい期限で決め直す。
 */
import type { Database } from "bun:sqlite";
import type { ExecResult } from "../claude/claude.ts";

/** 期限のこれだけ前から知らせる。 */
export const LOGIN_WARN_MS = 3 * 24 * 3600_000;
/** 期限を読み直す間（見回りのたびには読まない）。 */
export const LOGIN_CHECK_MS = 3600_000;

/** `claude auth status --json` から読んだもの。`expiresAt` は期限（ミリ秒）で、答えになければ null。 */
export type LoginStatus = { loggedIn: boolean; expiresAt: number | null };

/**
 * `claude auth status --json` の出力を読む。サインインしていなければ終了コードは 1 でも JSON を返すので、終了コードでは決めない。
 * `loginExpiresAt` は ISO の日時か数（秒かミリ秒）のどちらでも読む。JSON として読めなければ null（分からないので何もしない）。
 */
export function parseLoginStatus(result: ExecResult): LoginStatus | null {
  let data: unknown;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { loggedIn, loginExpiresAt } = data as { loggedIn?: unknown; loginExpiresAt?: unknown };
  if (typeof loggedIn !== "boolean") return null;
  return { loggedIn, expiresAt: expiresOf(loginExpiresAt) };
}

/** プロファイルが使っている Claude のアカウント。`email` はメールアドレス、`org` は組織の名前、`team` は Team のプランか。読めないものは null。 */
export type LoginAccount = { email: string | null; org: string | null; team: boolean };

/**
 * `claude auth status --json` の出力から、アカウント（`email`・`orgName`・`subscriptionType`）を読む。
 * JSON として読めないか、メールアドレスも組織の名前もなければ null。
 */
export function parseLoginAccount(result: ExecResult): LoginAccount | null {
  let data: unknown;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { email, orgName, subscriptionType } = data as { email?: unknown; orgName?: unknown; subscriptionType?: unknown };
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
  const account = { email: text(email), org: text(orgName), team: text(subscriptionType)?.toLowerCase() === "team" };
  return account.email === null && account.org === null ? null : account;
}

function expiresOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && value !== "") {
    const at = Date.parse(value);
    return Number.isNaN(at) ? null : at;
  }
  return null;
}

/** 知らせる段階。`soon` はもうすぐ切れる、`expired` は切れた。 */
export type LoginStage = "soon" | "expired";

/** 知らせる段階。サインインしていないか期限を過ぎていれば `expired`、期限まで `LOGIN_WARN_MS` を切っていれば `soon`、ほかは null（知らせない）。 */
export function loginStage(status: LoginStatus, now: number): LoginStage | null {
  if (!status.loggedIn || (status.expiresAt !== null && status.expiresAt <= now)) return "expired";
  return status.expiresAt !== null && status.expiresAt - now <= LOGIN_WARN_MS ? "soon" : null;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS login_notices (
  profile TEXT PRIMARY KEY,
  stage TEXT NOT NULL,
  expires_at INTEGER,
  question INTEGER NOT NULL,
  at INTEGER NOT NULL
)`;

/** 知らせたプロファイル（ディレクトリ）と、知らせたときの段階と期限（なければ null）と、その連絡の番号。 */
export type LoginNotice = { stage: LoginStage; expiresAt: number | null; question: number };

export class LoginNotices {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  get(profile: string): LoginNotice | null {
    const row = this.db.query("SELECT stage, expires_at, question FROM login_notices WHERE profile = $profile").get({ profile }) as
      | { stage: LoginStage; expires_at: number | null; question: number }
      | null;
    return row === null ? null : { stage: row.stage, expiresAt: row.expires_at, question: row.question };
  }

  set(profile: string, stage: LoginStage, expiresAt: number | null, question: number, at: number): void {
    this.db
      .query("INSERT OR REPLACE INTO login_notices (profile, stage, expires_at, question, at) VALUES ($profile, $stage, $expiresAt, $question, $at)")
      .run({ profile, stage, expiresAt, question, at });
  }

  /** 知らせた通知の番号から、そのプロファイル（ディレクトリ）を引く表。 */
  byQuestion(): Map<number, string> {
    const rows = this.db.query("SELECT profile, question FROM login_notices").all() as { profile: string; question: number }[];
    return new Map(rows.map((row) => [row.question, row.profile]));
  }

  drop(profile: string): void {
    this.db.query("DELETE FROM login_notices WHERE profile = $profile").run({ profile });
  }
}
