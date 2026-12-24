// Claude のサインインの処理。プロファイルごとの期限の見回りと通知、コンソールの「サインイン」の画面からの入り直し、設定の「アカウント」の画面の一覧。
// `claude auth login` は `Signins`、通知の登録は `QuestionDesk`、プロファイルの場所は `PersonaDesk` に任せる。サインインのコードと認証情報は、記録にもログにも出さない。

import type { Claude } from "../claude/claude.ts";
import { DenError } from "../state/errors.ts";
import { type LoginAccount, type LoginStage, loginStage, parseLoginAccount, parseLoginStatus } from "../state/login-expiry.ts";
import { localTime } from "./meeting-desk.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import { groupsOf, type Profile } from "../config/profile.ts";
import { signinUrl } from "../state/push.ts";
import type { QuestionDesk } from "./question-desk.ts";
import { parseQuestionRef } from "../state/questions.ts";
import { tilde } from "../config/repos.ts";
import { type SigninOptions, Signins, type SigninView } from "../claude/signin.ts";
import type { State } from "../state/state.ts";
import { SUPPORT_ID } from "../config/support.ts";

/** 「サインイン」の画面の様子（`get_signin`）。`state` の `idle` はまだ始めていない。`stage` と `stage_expires_at` は、知らせている期限の段階とその期限。 */
export type SigninResult = Omit<SigninView, "state"> & { profile: string; state: SigninView["state"] | "idle"; stage: LoginStage | null; stage_expires_at: number | null };

/**
 * 設定の「アカウント」の画面の、プロファイル 1 つ分（`list_signins`）。`repos` はそのプロファイルを使うリポジトリの数。
 * `logged_in`・`expires_at`・`account` は `claude auth status` から読んだもので、読めなければ null。`stage` は期限の段階（もうすぐ切れる・切れた。どちらでもなければ null）。
 */
export type SigninProfile = { profile: string; repos: number; logged_in: boolean | null; expires_at: number | null; stage: LoginStage | null; account: LoginAccount | null };

export type SigninDeskDeps = {
  state: State;
  claude: Claude;
  questionDesk: QuestionDesk;
  /** `claude auth login` の走らせ方と、`claude` の受け口への回し方（`ManagerOptions.signin`）。 */
  signin?: Omit<SigninOptions, "authStatus" | "onDone">;
  /** プロファイルのディレクトリを返すとき、ここを `~` に縮める。 */
  home?: string;
  dirExists: (path: string) => Promise<boolean>;
  personas: PersonaDesk;
};

export class SigninDesk {
  private readonly now: () => number;
  /** コンソールから Claude にサインインし直す（#1409）。 */
  private readonly signins: Signins;

  constructor(private readonly deps: SigninDeskDeps) {
    this.now = deps.state.core.now;
    this.signins = new Signins({
      ...deps.signin,
      authStatus: (configDir) => deps.claude.authStatus(configDir),
      // 済んだら、そのプロファイルの期限を読み直して、サインインの期限の連絡を片付ける
      onDone: (dir) => void this.recheckLogin(dir).catch((error: unknown) => console.error("login:", error)),
    });
  }

  /**
   * Claude のサインインの期限（#1407）。既定のプロファイルと、`repos.json` に出てくるプロファイル（ディレクトリがあるもの）ごとに `claude auth status` を読む。
   * 期限が 3 日を切ったか切れていたら、どのプロファイルがいつ切れるかを、サポートの名前のアカウントの通知（`account`）で知らせる（Web Push でも届き、押すと「サインイン」の画面を開く）。
   * 同じプロファイルは、同じ期限のうちは段階（もうすぐ切れる・切れた）ごとに 1 回だけ（利用者が片付けても重ねない）。
   * もうすぐ切れると知らせた後に切れたら、答えを待つ前の通知を取り下げて、もう 1 回知らせる。
   * 期限が知らせたときと変わるか、知らせなくてよくなれば入り直したとみなし、答えを待つ通知を取り下げて記録を消してから、新しい期限で決め直す。
   * 読めなかったプロファイルは何もしない。通知を登録できなければ（サポートを持たない den ではログにだけ出す）記録せず、次の見回りでやり直す。
   * 1 つのプロファイルで投げても、残りのプロファイルは読む。
   */
  async loginTick(): Promise<void> {
    for (const group of await this.groups()) await this.checkLogin(group);
  }

  /** プロファイル `group` のサインインの期限を読み、知らせるか片付ける（`loginTick` の 1 つ分）。投げない。 */
  private async checkLogin(group: string | null): Promise<void> {
    const profile = this.deps.personas.profileOfGroup(group);
    try {
      if (group !== null && !(await this.deps.dirExists(profile.dir))) return;
      const status = parseLoginStatus(await this.deps.claude.authStatus(profile.configDir));
      if (status === null) return;
      let known = this.deps.state.loginNotices.get(profile.dir);
      const now = this.now();
      const stage = loginStage(status, now);
      // 期限が知らせたときと違うか、知らせなくてよくなったら入り直したとみなし、古い通知を片付けてから段階を決め直す
      // （入り直しても新しい期限が近いことがあるので、段階だけでは見分けない。期限を返さないサインインもあるので、期限だけでも見分けない）
      if (known !== null && (known.expiresAt !== status.expiresAt || stage === null)) {
        this.deps.state.loginNotices.drop(profile.dir);
        this.withdrawLoginNotice(known.question, "入り直した");
        known = null;
      }
      if (stage === null) return;
      // 同じ期限では、もうすぐ切れるから切れたに変わったときだけ知らせ直す
      if (known?.stage === stage || known?.stage === "expired") return;
      const question = this.addLoginNotice(profile, stage, status.expiresAt, now);
      if (question === null) return;
      if (known !== null) this.withdrawLoginNotice(known.question, "サインインが切れたので知らせ直した");
      this.deps.state.loginNotices.set(profile.dir, stage, status.expiresAt, question, now);
    } catch (error) {
      console.error(`login: ${profile.dir} のサインインの期限を見られません:`, error);
    }
  }

  /** コンソールからサインインし直したプロファイル（ディレクトリ `dir`）の期限を、見回りを待たずに読み直す。 */
  private async recheckLogin(dir: string): Promise<void> {
    for (const group of await this.groups()) if (this.deps.personas.profileOfGroup(group).dir === dir) return this.checkLogin(group);
  }

  /** Claude のサインインの期限を、アカウントの通知で知らせる。登録した通知の番号を返す（サポートのいない den と、登録できなかったときは null）。 */
  private addLoginNotice(profile: Profile, stage: LoginStage, expiresAt: number | null, now: number): number | null {
    const where = tilde(profile.dir, this.deps.home);
    const when = stage === "expired" || expiresAt === null ? "切れました" : ` ${localTime(expiresAt)} に切れます`;
    const text = `Claude のサインイン（${where}）が${when}。`;
    const support = this.deps.state.core.supportRepo();
    if (!support) {
      console.error(`login: サポートのいない den なので、通知に出せません: ${text}`);
      return null;
    }
    try {
      const row = this.deps.state.questions.ask(SUPPORT_ID, text, [], null, now, "account");
      this.deps.questionDesk.pushQuestion(support, null, row, text, signinUrl(where));
      this.deps.questionDesk.questionResult(support, row);
      this.deps.state.core.changes.notify();
      return parseQuestionRef(row.id);
    } catch (error) {
      console.error(`login: ${where} のサインインの期限を通知に出せません:`, error);
      return null;
    }
  }

  /**
   * コンソールの「サインイン」の画面の様子（`get_signin`）。`profile` はプロファイルのディレクトリ（`~/.claude-xxx`）。
   * サインインの様子（始めていなければ `idle`）と、知らせている期限の段階（`stage`。もうすぐ切れる・切れた。知らせていなければ null）とその期限を返す。
   */
  async getSignin(profile: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, this.signins.view(found.dir));
  }

  /**
   * 設定の「アカウント」の画面に出す、den が見張るプロファイル（既定と、`repos.json` で使うプロファイルのうちディレクトリのあるもの）の一覧（`list_signins`）。
   * プロファイルごとに `claude auth status` を読み、使うリポジトリの数、サインインの期限とその段階、使っている Claude のアカウントを返す。読めなかったプロファイルは null を返す。
   */
  async listSignins(): Promise<{ profiles: SigninProfile[] }> {
    const repos = await this.deps.state.core.repos();
    const now = this.now();
    const rows = await Promise.all(
      groupsOf(repos).map(async (group): Promise<SigninProfile | null> => {
        const profile = this.deps.personas.profileOfGroup(group);
        const unreadable = (error: unknown) => {
          console.error(`login: ${profile.dir} のサインインの様子を読めません:`, error);
          return null;
        };
        // ディレクトリがあるか分からないときは、そのプロファイルだけ読めないことにする
        const exists = group === null ? true : await this.deps.dirExists(profile.dir).catch(unreadable);
        if (exists === false) return null;
        const result = exists === null ? null : await this.deps.claude.authStatus(profile.configDir).catch(unreadable);
        const status = result && parseLoginStatus(result);
        return {
          profile: tilde(profile.dir, this.deps.home),
          repos: repos.filter((repo) => repo.group === group).length,
          logged_in: status?.loggedIn ?? null,
          expires_at: status?.expiresAt ?? null,
          stage: status ? loginStage(status, now) : null,
          account: result ? parseLoginAccount(result) : null,
        };
      }),
    );
    return { profiles: rows.filter((row): row is SigninProfile => row !== null) };
  }

  /** サインインし直すのを始める（`start_signin`）。`claude auth login` を走らせ、承認の画面のアドレスは待たずに返す（`get_signin` で読む）。 */
  async startSignin(profile: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, await this.signins.start(found.dir, found.configDir));
  }

  /** 画面に貼り付けた、承認の後のコードを `claude` に渡す（`send_signin_code`）。コードの形のものだけを受ける。 */
  async sendSigninCode(profile: unknown, code: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, this.signins.sendCode(found.dir, code));
  }

  /** den の受け口（`GET /signin/callback`）に届いた `code` と `state` を、`claude` の localhost の受け口へ回す。回したプロファイル（`~/.claude-xxx`）を返す。 */
  async signinCallback(code: unknown, state: unknown): Promise<string> {
    return tilde(await this.signins.callback(code, state), this.deps.home);
  }

  private signinResult(profile: Profile, view: SigninView | null): SigninResult {
    const notice = this.deps.state.loginNotices.get(profile.dir);
    return {
      profile: tilde(profile.dir, this.deps.home),
      ...(view ?? { state: "idle", url: null, local_url: null, expires_at: null, error: null }),
      stage: notice?.stage ?? null,
      stage_expires_at: notice?.expiresAt ?? null,
    };
  }

  /** プロファイルのディレクトリ（`~/.claude-xxx` か絶対パス）から、den の知っているプロファイル（既定と、repos.json に出てくるものでディレクトリのあるもの）。知らなければ `not_found`。 */
  private async profileNamed(value: unknown): Promise<Profile> {
    if (typeof value !== "string" || value === "") throw new DenError("invalid", "profile はプロファイルのディレクトリ（~/.claude-xxx）です");
    for (const group of await this.groups()) {
      const profile = this.deps.personas.profileOfGroup(group);
      if (value !== profile.dir && value !== tilde(profile.dir, this.deps.home)) continue;
      if (group !== null && !(await this.deps.dirExists(profile.dir))) break;
      return profile;
    }
    throw new DenError("not_found", `知らないプロファイルです: ${value}`);
  }

  /** サインインの期限の通知を、理由 `why` を付けて取り下げる。答えを待っていなければ（利用者が片付けた）何もしない。 */
  private withdrawLoginNotice(num: number, why: string): void {
    const { questionDesk, state: { questions } } = this.deps;
    const support = this.deps.state.core.supportRepo();
    if (!support || !questions.waitingNums().includes(num)) return;
    try {
      questionDesk.questionResult(support, questions.withdraw(num, SUPPORT_ID, why, this.now()));
      this.deps.state.core.changes.notify();
    } catch (error) {
      console.error(`login: #q${num} を取り下げられません:`, error);
    }
  }

  /** den が見張るプロファイル。既定のプロファイルと、`repos.json` に出てくるもの。 */
  private async groups(): Promise<Array<string | null>> {
    return groupsOf(await this.deps.state.core.repos());
  }
}
