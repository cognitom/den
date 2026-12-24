// 質問と指摘の処理。レビューの指摘の記録・取り込み・状態の付け替え、人格から利用者への質問・承認・連絡とその答え・取り下げ、コマンドの解説の依頼、人格が自分で残す失敗の記録、ブラウザの通知の登録。
// GitHub への問い合わせは `GithubDesk`、受け持ちは `Ownership`、お知らせの送信待ちは `NoticeQueue`、人格のオン・オフは `PowerDesk` に任せる。

import { DenError } from "../state/errors.ts";
import type { Events } from "../state/events.ts";
import { type Finding, type FindingRound, findingState, type GithubApproval, githubFinding, newFindings, optionalText, parseFindingRef, type SkillWindow, splitTarget } from "../state/findings.ts";
import type { GithubDesk } from "./github-desk.ts";
import { issueArg, itemUrl } from "../state/ownership.ts";
import type { PowerDesk } from "./power-desk.ts";
import { INBOX_URL } from "../state/push.ts";
import { answerRequest } from "../state/question-notice.ts";
import { answerChoice, isNoticeKind, kindChoices, parseQuestionRef, type Question, type QuestionKind, questionChoices, questionKind, questionRecommend, questionText } from "../state/questions.ts";
import { redact } from "../transcript/redact.ts";
import { RepoRevs } from "../state/repo-revs.ts";
import { type Repo, sessionName, tilde } from "../config/repos.ts";
import type { SharedMemory } from "../config/shared-memory.ts";
import type { State } from "../state/state.ts";
import { isSupport, SUPPORT_ID, SUPPORT_SKILL } from "../config/support.ts";
import { reviewArgsOf } from "../transcript/uses.ts";

/** 質問を登録・聞き直し・答え・取り下げた結果。`repo` は質問した人格のリポジトリの短縮名。 */
export type QuestionResult = { repo: string; question: Question; questions_rev: number };

/** 指摘のツールの結果のうち、どれも返すもの。`issue` は指摘のある issue。 */
type FindingsBase = { repo: string; repo_full: string; issue: number; findings_rev: number };

export type QuestionDeskDeps = {
  state: State;
  /** 共有のメモリ（コアルールの直しの案）。メモリの置き場所を持たない den は null。 */
  shared: SharedMemory | null;
  /** プロファイルのディレクトリを返すとき、ここを `~` に縮める。 */
  home: string | undefined;
  /** 連絡係を持つ den か。持たなければ、人格に知らせる操作を断る。 */
  liaison: boolean;
  github: GithubDesk;
  power: PowerDesk;
};

export class QuestionDesk {
  private readonly events: Events;
  private readonly now: () => number;
  /** 指摘のリビジョン（`daemon.findings_rev`）。 */
  readonly findingsRevs: RepoRevs;

  constructor(private readonly deps: QuestionDeskDeps) {
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.findingsRevs = new RepoRevs(deps.state.core);
  }

  /**
   * issue のレビューの指摘を 1 つの回として記録する（`record_findings`）。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * `round` を省けば次の回にする。`pr` は回でレビューした PR の番号（`Findings.record`）。issue と PR が GitHub にあるかは確かめない。記録したら `findings_rev` を上げる。
   */
  async recordFindings(repoName: string, issue: unknown, round: unknown, pr: unknown, findings: unknown): Promise<FindingsBase & { round: number; pr: number | null; findings: Finding[] }> {
    const number = issueArg(issue);
    const roundNumber = optionalPositive(round, "round");
    const prNumber = optionalPositive(pr, "pr");
    const rows = newFindings(findings);
    const repo = await this.deps.state.core.repoNamed(repoName);
    const recorded = this.deps.state.findings.record(repo.fullName, number, roundNumber, prNumber, rows, this.now());
    // PR のある回なら、レビューした PR をコンソールに早く出す。終わりは待たない（続けて頼まれたら 1 回にまとまる）
    if (recorded.pr !== null) this.deps.github.pollRepo(repo).catch((error) => console.error("work:", error));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, ...recorded, findings_rev: this.findingsRevs.bump(repo) };
  }

  /**
   * PR の GitHub のレビュー（行ごとの指摘とレビュー全体へのコメント。PR の会話欄のコメントは除く）のうち、まだ取り込んでいないものを、
   * issue の 1 つの回として取り込む（`import_github_reviews`）。取り込むものがなければ回を作らず、`round` が null。GitHub には書き戻さない。
   * 取得できなければ（ない PR も）`github_failed`。取り込んだら `findings_rev` を上げる。
   */
  async importGithubReviews(repoName: string, issue: unknown, pr: unknown): Promise<FindingsBase & { round: number | null; pr: number; author: string | null; findings: Finding[]; approvals: GithubApproval[] }> {
    const number = issueArg(issue);
    const prNumber = optionalPositive(pr, "pr");
    if (prNumber === null) throw new DenError("invalid", "pr は 1 以上の整数です");
    const repo = await this.deps.state.core.repoNamed(repoName);
    const reviews = await this.deps.state.workState.pullReviews(repo.fullName, prNumber);
    if (!reviews) throw new DenError("github_failed", `PR #${prNumber} のレビューを GitHub から取得できませんでした（PR でない番号かもしれません）`);
    const imported = this.deps.state.findings.importGithub(repo.fullName, number, prNumber, reviews.items.map(githubFinding), reviews.approvals, this.now());
    const base = { repo: repo.name, repo_full: repo.fullName, issue: number, pr: prNumber, author: reviews.author };
    if (!imported) return { ...base, round: null, findings: [], approvals: [], findings_rev: this.findingsRevs.of(repo) };
    this.deps.github.pollRepo(repo).catch((error) => console.error("work:", error));
    return { ...base, round: imported.round, findings: imported.findings, approvals: imported.approvals, findings_rev: this.findingsRevs.bump(repo) };
  }

  /** issue のレビューの指摘を回ごとに返す（`list_findings`）。`pr` を付ければその PR の回だけ。`findings_rev` は読む前のリビジョン。 */
  async listFindings(repoName: string, issue: unknown, pr: unknown): Promise<FindingsBase & { rounds: FindingRound[] }> {
    const number = issueArg(issue);
    const prNumber = optionalPositive(pr, "pr");
    const repo = await this.deps.state.core.repoNamed(repoName);
    const rev = this.findingsRevs.of(repo);
    const rounds = this.deps.state.findings.list(repo.fullName, number, prNumber, (window) => this.skillArgsOf(repo.fullName, window));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, rounds, findings_rev: rev };
  }

  /**
   * レビューの指摘の状態を替える（`set_finding`）。`finding` は `#<番号>-<記号>`（番号は PR か、PR のない回の issue）。替えたら `findings_rev` を上げる。
   * 分けた先が指摘のある issue 自身（同じリポジトリの同じ番号）なら `invalid`。返す `issue` は指摘のある issue。
   */
  async setFinding(repoName: string, finding: unknown, state: unknown, reason: unknown, splitTo: unknown): Promise<FindingsBase & { finding: Finding }> {
    const ref = parseFindingRef(finding);
    const next = findingState(state);
    const why = optionalText(reason, "reason");
    const target = splitTarget(splitTo);
    const repo = await this.deps.state.core.repoNamed(repoName);
    const changed = this.deps.state.findings.set(repo.fullName, ref.number, ref.label, next, why, target?.text ?? null, this.now(), (issue) => {
      if (target !== null && target.number === issue && (target.repo === null || target.repo.toLowerCase() === repo.fullName.toLowerCase())) {
        throw new DenError("invalid", `split_to が指摘のある issue（#${issue}）自身です`);
      }
    });
    return { repo: repo.name, repo_full: repo.fullName, issue: changed.issue, finding: changed.finding, findings_rev: this.findingsRevs.bump(repo) };
  }

  /**
   * コンソールから、見送り（`declined`）の指摘を採用（`accepted`。`accept_finding`）か別 issue（`split`。`split_finding`。#1443）に替える。
   * 替えたことを、連絡係でその指摘の回を記録した人格に知らせる（返す `persona`）。採用なら人格は直しを担当に送り、別 issue なら issue を立てて `set_finding` で分けた先を入れる（それまで分けた先は空）。
   * 記録した人格が分からない（PR のない回など）か一覧にいなければ、指摘のある issue のオーナー、それもいなければリポジトリのメインに知らせる。だれもいなければ `conflict`。
   * 理由は「見送りから採用（別イシュー）に替えました。<知らせた人格> に知らせました」に置き換える。見送りでない指摘は `conflict`、ない指摘は `not_found`。
   * PR のある回の指摘を採用に替えるのは、その PR が open だと den が分かるときだけ。マージしたか閉じた PR（直しを入れる先がない）と、状態の分からない PR では `conflict`（#1443）。別 issue なら PR の状態は問わない。
   * 知らせる人格がオフラインならオンにしに行く（待たない。オンにできなくてもお知らせは取っておき、オンラインになったら届ける）。
   * お知らせは `den.db`（`finding_notices`）にも残し、届ける前に den が止まったら起動した den が届ける。届ける前に宛先の担当がおいとましたら、メインに付け替える。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   */
  async changeDeclined(repoName: string, finding: unknown, to: "accepted" | "split"): Promise<FindingsBase & { finding: Finding; persona: { id: string; name: string } }> {
    const ref = parseFindingRef(finding);
    const word = to === "accepted" ? "採用" : "別イシュー";
    if (!this.deps.liaison) throw new DenError("unavailable", `連絡係を起動しない設定（DEN_LIAISON=false）なので、${word}に替えたことを知らせられません`);
    const repo = await this.deps.state.core.repoNamed(repoName);
    const text = `#${ref.number}-${ref.label}`;
    const found = this.deps.state.findings.get(repo.fullName, ref.number, ref.label);
    if (found === null) throw new DenError("not_found", `${text} の指摘はありません`);
    if (to === "accepted" && found.pr !== null) {
      const pull = this.deps.state.workState.get(repo.fullName)?.pulls.find((row) => row.number === found.pr);
      if (pull?.state !== "open") throw new DenError("conflict", `${text} の PR #${found.pr} が open だと確かめられないので、採用に替えられません（マージしたか閉じた PR には、直しを入れる先がありません）`);
    }
    // マージして issue が閉じるとキューから外れてオーナーも引けないので、最後はリポジトリのメインに知らせる
    const receiver = [found.recorded_by, this.deps.state.ownership.liveOwner(repo, found.issue)?.persona, repo.name].find((id) => id != null && this.deps.state.core.store.get(id));
    if (receiver == null) throw new DenError("conflict", `${text} の回を記録した人格も、#${found.issue} のオーナーも、${repo.name} のメインもいないので、知らせる相手がいません`);
    const [record, home] = await this.deps.state.core.require(receiver);
    const name = sessionName(home, record.role);
    // 人格を引く間（await）に替わっていないかを、替える直前に見直す
    const now = this.deps.state.findings.get(repo.fullName, ref.number, ref.label);
    if (now?.finding.state !== "declined") throw new DenError("conflict", `${text} は見送りの指摘ではありません`);
    const changed = this.deps.state.findings.set(repo.fullName, ref.number, ref.label, to, `見送りから${word}に替えました。${name} に知らせました`, null, this.now(), undefined, true);
    // お知らせは den.db にも残し、届ける前に den が止まったら起動した den が届ける
    const key = `${repo.fullName.toLowerCase()}${text}`;
    const url = itemUrl(repo, found.issue, "issue");
    const notice = { key, persona: record.id, text: to === "accepted" ? acceptedText(text, found.issue, url) : splitText(text, found.issue, url) };
    this.deps.state.findingNotices.add(notice, this.now());
    this.deps.state.noticeQueue.notifyQuestion({ kind: "finding", ...notice });
    const result = { repo: repo.name, repo_full: repo.fullName, issue: changed.issue, finding: changed.finding, findings_rev: this.findingsRevs.bump(repo), persona: { id: record.id, name } };
    // オンにするのは待たない（オンにできなくてもお知らせは取っておき、オンラインになったら届ける）
    this.deps.power.switchOn(record.id).catch((error: unknown) => console.error(`findings: ${text} を${word}に替えたことを届ける ${record.id} をオンにできません:`, error));
    return result;
  }

  /**
   * 人格から利用者への質問を登録する（`ask_question`）。`question` を付ければ、答えを待つ自分のその質問の文と選択肢を置き換えて聞き直す
   * （答え済み・取り下げとほかの人格の質問は `conflict`、ない番号は `not_found`）。`recommend` は勧める選択肢の 1 始まりの番号で、
   * 聞き直しでは付けた値に置き換え、省けば外す。選択肢のない質問に付けたら `invalid`。`kind` は聞き直しで省けば元の種類のまま、新しく登録するときに省けば質問。`id` は人格の id か `owner/repo`（そのメイン）。登録・聞き直したら `questions_rev` を上げる。
   */
  async askQuestion(id: string, text: unknown, choices: unknown, question: unknown, recommend: unknown, kind?: unknown): Promise<QuestionResult> {
    const num = question === undefined || question === null ? null : parseQuestionRef(question);
    // コアルールの直しの案の承認は、文を替えさせない（承認の文と入れ替わる案がずれないように。聞き直しは propose_core_rule でだけ。#1101）
    if (num !== null && this.deps.shared && (await this.deps.shared.proposalFor(num)) !== null) {
      throw new DenError("conflict", `#q${num} はコアルールの直しの案の承認なので、聞き直しません。案を直すときは propose_core_rule で出し直してください`);
    }
    return this.putQuestion(id, text, choices, num, recommend, kind);
  }

  /** 質問を登録する・聞き直す（`askQuestion` の中身。コアルールの直しの案の承認の聞き直しは `MeetingDesk.proposeCoreRule` からだけ、ここを直に呼ぶ）。 */
  async putQuestion(id: string, text: unknown, choices: unknown, num: number | null, recommend: unknown, kind?: unknown): Promise<QuestionResult> {
    const body = questionText(text);
    // アカウントの通知は den が登録して片付ける（人格が文を替えたり、ほかの種類にしたりしない）
    if (num !== null && this.deps.state.questions.get(num).kind === "account") throw new DenError("conflict", `#q${num} は den のアカウントの通知なので、聞き直しません`);
    // 聞き直しで kind を省いたら、元の種類のまま（承認・連絡が質問に戻らないように）
    const sort = num !== null && (kind === undefined || kind === null) ? this.deps.state.questions.get(num).kind : questionKind(kind);
    const list = kindChoices(sort, questionChoices(choices), recommend);
    const pick = sort === "question" ? questionRecommend(recommend, list) : null;
    const [record, repo] = await this.deps.state.core.resolve(id, true);
    const row =
      num === null ? this.deps.state.questions.ask(record.id, body, list, pick, this.now(), sort) : this.deps.state.questions.update(num, record.id, body, list, pick, this.now(), sort);
    // 新しく登録したものだけ知らせる（聞き直しでは知らせない）
    if (num === null) this.pushQuestion(repo, record.role, row, row.text);
    return this.questionResult(repo, row);
  }

  /**
   * 質問・承認・連絡を、その種類をオンにしているブラウザに Web Push で知らせる（`push.ts`）。題は人格の名前、文は `body`。送り終えるのは待たず、失敗はログにだけ出す。
   * 人格の `ask_question` の新しい登録と、den が登録する連絡（`MeetingDesk` の急ぎの速報の登録・追記、`SigninDesk` のサインインの期限）から呼ぶ。
   */
  pushQuestion(repo: Repo, role: string | null, row: Question, body: string, url = INBOX_URL): void {
    // 答えを待つ番号を載せ、受けたブラウザが答え済み・取り下げの質問の通知を閉じられるようにする
    const message = { title: sessionName(repo, role), body, url, tag: row.id, waiting: this.deps.state.questions.waitingNums() };
    this.deps.state.pushes.notify(row.kind, message).catch((error: unknown) => console.error(`push: ${row.id} を知らせられません:`, error));
  }

  /** ブラウザの通知（`get_push`）。VAPID の公開鍵と、購読の宛先 `endpoint` がオンにしている種類（登録していなければ null。`endpoint` を省いても null）を返す。 */
  getPush(endpoint: unknown): { public_key: string; kinds: QuestionKind[] | null } {
    return { public_key: this.deps.state.pushes.publicKey, kinds: this.deps.state.pushes.kindsOf(endpoint) };
  }

  /** ブラウザの通知の購読を登録するか、オンにする種類を置き換える（`set_push`）。 */
  setPush(subscription: unknown, kinds: unknown): { kinds: QuestionKind[] } {
    return { kinds: this.deps.state.pushes.save(subscription, kinds) };
  }

  /** ブラウザの通知の購読を外す（`remove_push`）。 */
  removePush(endpoint: unknown): { removed: boolean } {
    return { removed: this.deps.state.pushes.remove(endpoint) };
  }

  /** 答えを待つ自分の質問を番号の順に返す（`list_my_questions`）。`questions_rev` は読む前のリビジョン。 */
  async listMyQuestions(id: string): Promise<{ id: string; questions: Question[]; questions_rev: number }> {
    const [record, repo] = await this.deps.state.core.resolve(id, true);
    return { id: record.id, questions: this.deps.state.questions.list([record.id], true), questions_rev: this.deps.state.questionsRevs.of(repo) };
  }

  /**
   * 人格の質問を、人格ごとに番号の順で返す（`list_questions`）。コンソールから呼ぶ。答え済み・取り下げも返す（記録の保持期間で消える）。
   * `repoName` を付ければ、そのリポジトリ（短縮名か `owner/repo`）の人格だけ。`waiting` が true なら答えを待つものだけ（コンソールの「通知」の画面）。
   * `questions_rev` は読む前の、返したリポジトリのリビジョン。
   */
  async listQuestions(repoName: unknown, waiting?: unknown): Promise<{ personas: Array<{ id: string; repo: string; questions: Array<Question & { profile?: string }> }>; questions_rev: Record<string, number> }> {
    if (repoName !== undefined && repoName !== null && typeof repoName !== "string") throw new DenError("invalid", "repo は文字列です");
    if (waiting !== undefined && waiting !== null && typeof waiting !== "boolean") throw new DenError("invalid", "waiting は真偽値です");
    const repos = await this.deps.state.core.availableRepos();
    const shown = typeof repoName === "string" ? repos.filter((repo) => repo.name === repoName || repo.fullName.toLowerCase() === repoName.toLowerCase()) : repos;
    if (typeof repoName === "string" && shown.length === 0) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    const names = new Set(shown.map((repo) => repo.name));
    const questions_rev = Object.fromEntries(shown.map((repo) => [repo.name, this.deps.state.questionsRevs.of(repo)] as const));
    const entries = this.deps.state.core.records(repos).filter(([record]) => names.has(record.repo));
    // アカウントの通知には、サインインし直すプロファイル（~/.claude-xxx）を添える（コンソールの「サインインの画面を開く」の行き先）
    const profiles = this.deps.state.loginNotices.byQuestion();
    const rows = this.deps.state.questions.list(entries.map(([record]) => record.id), waiting === true).map((row) => {
      const dir = row.kind === "account" ? profiles.get(parseQuestionRef(row.id)) : undefined;
      return dir === undefined ? row : { ...row, profile: tilde(dir, this.deps.home) };
    });
    const byPersona = Map.groupBy(rows, (row) => row.persona);
    const personas = entries.flatMap(([record, repo]) => {
      const questions = byPersona.get(record.id);
      return questions ? [{ id: record.id, repo: repo.name, questions }] : [];
    });
    return { personas, questions_rev };
  }

  /**
   * コンソールから質問に答える（`answer_question`）。`choice` は選択肢の文か 1 始まりの番号で、要る。答え済みにして、連絡係で人格に届ける。
   * コンソールから自由な文は受け取らない（「公開の原則」）。選択肢のない質問は、チャットで答えてもらう。
   * 答え済み・取り下げは `conflict`、ない番号は `not_found`。オフラインの人格はオンにしに行く（オンにできなくても答えは残し、オンラインになったら届ける）。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では届けられないので `unavailable`。
   */
  async answerQuestion(question: unknown, choice: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const picked = answerChoice(choice);
    if (picked === null) throw new DenError("invalid", "choice（選択肢の文か 1 始まりの番号）が要ります");
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、答えを届けられません");
    const [record, repo] = await this.deps.state.core.require(this.deps.state.questions.personaOf(num));
    const row = this.deps.state.questions.answer(num, null, picked, null, false, this.now());
    // 利用者がコンソールで承認した、コアルールの直しの案を項目に入れ替える（#1101）
    if (row.kind === "approval" && row.persona === SUPPORT_ID && this.deps.shared) {
      try {
        await this.deps.shared.applyProposal(num, this.now());
      } catch (error) {
        console.error(`memory: #q${num} のコアルールの直しの案を入れ替えられません:`, error);
      }
    }
    this.deps.state.noticeQueue.notifyQuestion(answerRequest(row));
    const result = this.questionResult(repo, row);
    // オンにするのは待たない（オンにできなくても答えは取っておき、オンラインになったら届ける）
    this.deps.power.switchOn(record.id).catch((error: unknown) => console.error(`questions: #q${num} の答えを届ける ${record.id} をオンにできません:`, error));
    return result;
  }

  /**
   * コンソールから、答えを待つ質問を利用者が取り下げる（`dismiss_question`）。理由は「利用者が取り下げた」。答えと同じく、連絡係で人格に知らせる。
   * 答え済み・取り下げは `conflict`、ない番号は `not_found`。答えと違い、オフラインの人格はオンにせず、お知らせは取っておいて次にオンラインになったら届ける。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   * 連絡（`kind` が `notice`）の取り下げは、利用者が片付けただけなので人格に知らせない（連絡係を持たない den でも取り下げられる）。
   */
  async dismissQuestion(question: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const notice = isNoticeKind(this.deps.state.questions.get(num).kind);
    if (!notice && !this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、取り下げを知らせられません");
    const [, repo] = await this.deps.state.core.require(this.deps.state.questions.personaOf(num));
    const row = this.deps.state.questions.withdrawByUser(num, this.now());
    if (row.persona === SUPPORT_ID) await this.dropCoreProposal(num);
    if (!notice) this.deps.state.noticeQueue.notifyQuestion(answerRequest(row));
    return this.questionResult(repo, row);
  }

  /**
   * コンソールの詳細の「解説」（`explain_command`）。人格 `persona`（id か `owner/repo`）が打った Bash の記録 `seq`（サブエージェントの記録も、ブロックされたものも）のコマンドの解説を、連絡係でサポートに頼む。
   * 届けるコマンドは、記録に残した伏せたもの。コンソールから自由な文は受け取らない（「公開の原則」）。
   * サポートがオフラインならオンにしに行き（待たない。オンにできなくても依頼は取っておく）、オンラインになったら届ける。まだ届けていない同じ記録の依頼は重ねない。
   * 届けている途中（`NoticeDesk.pendingNotices` が取り出した分）の同じ依頼にも重ねない。
   * サポートを持たない den と、連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。`seq` が 1 以上の整数でないか、記録のコマンドが長すぎるか、サポート自身なら `invalid`、
   * 知らない人格と、記録がない・Bash のコマンドを持たない・その人格の記録でないなら `not_found`。
   */
  async explainCommand(persona: string, seq: unknown): Promise<{ persona: { id: string; name: string }; support: { id: string; name: string } }> {
    if (!Number.isSafeInteger(seq) || (seq as number) < 1) throw new DenError("invalid", "seq は記録の seq（1 以上の整数）です");
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、解説を頼めません");
    const support = this.deps.state.core.supportRepo();
    if (!support) throw new DenError("unavailable", "サポートのいない den なので、解説を頼めません");
    const [record, repo] = await this.deps.state.core.resolve(persona);
    if (isSupport(repo)) throw new DenError("invalid", "サポート自身のコマンドの解説は頼めません");
    const found = this.events.bashCommand(seq as number);
    if (!found || found.persona !== record.id) throw new DenError("not_found", `${record.id} の Bash の記録がありません: ${seq}`);
    const command = found.command;
    if (command.length > EXPLAIN_COMMAND_MAX) throw new DenError("invalid", `記録のコマンドが ${EXPLAIN_COMMAND_MAX} 文字を超えるので、解説を頼めません`);
    const name = sessionName(repo, record.role);
    this.deps.state.noticeQueue.notifyQuestion({ kind: "explain", persona: SUPPORT_ID, key: `${record.id}\n${seq}`, text: explainText(name, command) });
    this.deps.state.core.changes.notify();
    // オンにするのは待たない（オンにできなくても依頼は取っておき、オンラインになったら届ける）
    this.deps.power.switchOn(SUPPORT_ID).catch((error: unknown) => console.error("support: コマンドの解説を届けるサポートをオンにできません:", error));
    return { persona: { id: record.id, name }, support: { id: SUPPORT_ID, name: sessionName(support, null) } };
  }

  /** チャットで答えをもらった自分の質問を、答えの要約を付けて答え済みにする（`record_answer`）。答え済み・取り下げとほかの人格の質問は `conflict`。 */
  async recordAnswer(id: string, question: unknown, choice: unknown, text: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const picked = answerChoice(choice);
    const body = questionText(text);
    const [record, repo] = await this.deps.state.core.resolve(id, true);
    // コアルールの直しの案は、利用者がコンソールで承認したときだけ入れ替える（議長が自分で答え済みにして入れ替えさせない。#1101）
    if (record.id === SUPPORT_ID && this.deps.shared && (await this.deps.shared.proposalFor(num)) !== null) {
      throw new DenError("conflict", `#q${num} はコアルールの直しの案の承認なので、利用者にコンソールで承認してもらいます`);
    }
    return this.questionResult(repo, this.deps.state.questions.answer(num, record.id, picked, body, true, this.now()));
  }

  /** 答えを待つ自分の質問を、理由を付けて取り下げる（`withdraw_question`）。答え済み・取り下げとほかの人格の質問は `conflict`。 */
  async withdrawQuestion(id: string, question: unknown, reason: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const why = questionText(reason, "reason");
    const [record, repo] = await this.deps.state.core.resolve(id, true);
    // アカウントの通知は、利用者が片付けるか、den がサインインし直したと見て取り下げる
    if (this.deps.state.questions.get(num).kind === "account") throw new DenError("conflict", `#q${num} は den のアカウントの通知なので、利用者か den が片付けます`);
    const row = this.deps.state.questions.withdraw(num, record.id, why, this.now());
    if (row.persona === SUPPORT_ID) await this.dropCoreProposal(num);
    return this.questionResult(repo, row);
  }

  /** 取り下げた承認 `num` のコアルールの直しの案を消す。消せなくてもログに残すだけ（案は承認を待つ質問がなければ入れ替わらない）。 */
  private async dropCoreProposal(num: number): Promise<void> {
    try {
      await this.deps.shared?.dropProposal(num);
    } catch (error) {
      console.error(`memory: #q${num} のコアルールの直しの案を消せません:`, error);
    }
  }

  /**
   * 人格が自分の失敗や頼まれていない操作を、短い文で自分の記録に残す（`record_slip`）。種類は `slip`。
   * 文は改行と空白の並びを 1 つの空白につぶして 1 行にしてから伏せる（`redact`）。`Authorization:` と値の間が改行でも伏せるため、つぶすのが先。
   * 空と長すぎる文（どちらもつぶした後で見る）は `invalid`。
   * 書けなければ（`addEvent` と違って）失敗を返す。人格が残せたと思い込まないように。
   */
  async recordSlip(id: string, text: unknown): Promise<{ id: string; seq: number; at: number; text: string }> {
    if (typeof text !== "string") throw new DenError("invalid", "text は文字列です");
    const collapsed = text.replace(/\s+/g, " ").trim();
    if (collapsed === "") throw new DenError("invalid", "text は空でない文字列です");
    if (collapsed.length > SLIP_TEXT_MAX) throw new DenError("invalid", `text は ${SLIP_TEXT_MAX} 文字までです`);
    const line = redact(collapsed);
    const [record] = await this.deps.state.core.resolve(id, true);
    const event = this.events.add(record.id, { at: this.now(), kind: "slip", text: line, tags: SLIP_TAGS, url: null });
    this.deps.state.core.changes.notify();
    return { id: record.id, seq: event.seq, at: event.at, text: event.text };
  }

  /** 質問を替えた結果。リポジトリの質問のリビジョンを上げ、コンソールに知らせる。 */
  questionResult(repo: Repo, question: Question): QuestionResult {
    return { repo: repo.name, question, questions_rev: this.deps.state.questionsRevs.bump(repo) };
  }

  /** `owner/repo` のリポジトリが `repos` にあれば、その指摘のリビジョンを上げる。 */
  bumpFindingsOf(repoFull: string, repos: readonly Repo[]): void {
    const repo = repos.find((row) => row.fullName.toLowerCase() === repoFull.toLowerCase());
    if (repo) this.findingsRevs.bump(repo);
  }

  /**
   * スキルの回の引数（`Findings.list` の `skillArgs`）。回を記録した人格（とそのサブエージェント）が、その PR を対象に、範囲の中で呼んだ一番新しいレビューのスキルの記録の引数。
   * 失敗した呼び出しは数えない。範囲に呼び出しがないか、引数を残す前の記録なら null。
   */
  skillArgsOf(repoFull: string, window: SkillWindow): string | null {
    const url = `https://github.com/${repoFull}/pull/${window.pr}`.toLowerCase();
    let found: { at: number; args: string } | null = null;
    for (const event of this.events.withUrl(url, window.persona)) {
      if (event.kind !== "tool" || event.failed === 1 || event.at > window.until || (window.after !== null && event.at <= window.after)) continue;
      const args = reviewArgsOf(event.text);
      if (args !== null && (found === null || event.at >= found.at)) found = { at: event.at, args };
    }
    return found?.args || null;
  }
}

/** 任意の 1 以上の整数の引数。なければ（null も）null。 */
function optionalPositive(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new DenError("invalid", `${name} は 1 以上の整数です`);
  return value as number;
}

/**
 * 見送りの指摘を利用者がコンソールで採用に替えたお知らせの文（#1416）。指摘の要約とタイトルは入れない（人格が `list_findings` で読む）。
 * `ref` は指摘の指し方（`#622-b`）、`issue` と `url` は指摘のある issue。
 */
export function acceptedText(ref: string, issue: number, url: string): string {
  return `den から、レビューの指摘のお知らせです。\n利用者がコンソールで、見送りにした指摘 ${ref}（#${issue}、${url}）を採用に替えました。list_findings で指摘を読み、直しを担当に送ってください。`;
}

/** 見送りの指摘を利用者がコンソールで別イシューに替えたお知らせの文（#1443）。引数は `acceptedText` と同じ。 */
export function splitText(ref: string, issue: number, url: string): string {
  return `den から、レビューの指摘のお知らせです。\n利用者がコンソールで、見送りにした指摘 ${ref}（#${issue}、${url}）を別イシューに替えました。list_findings で指摘を読んで issue を立て、set_finding で ${ref} の分けた先（split_to）にその issue を入れてください。`;
}

/** 解説を頼める記録のコマンドの長さの上限（文字）。 */
export const EXPLAIN_COMMAND_MAX = 20_000;

/** 人格が自分で残す記録（`record_slip`）の文の長さの上限（文字）。記録の 1 行に収まる短い文にする。 */
export const SLIP_TEXT_MAX = 200;

/** 人格が自分で残す記録（`record_slip`）のタグ。盤の出来事で目立たせる（ブロックされたツール呼び出しと同じ）。 */
const SLIP_TAGS = ["claude", "alert"];

/**
 * コンソールから頼んだコマンドの解説（`explain_command`）の、サポートに送るお知らせの文。`name` は打った人格のセッションの名前。
 * コマンドは、中のバッククォートの並びより長いフェンスで囲む。
 */
export function explainText(name: string, command: string): string {
  const longest = Math.max(0, ...[...command.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [
    "den から、コマンドの解説の依頼です（利用者がコンソールの詳細から頼みました）。",
    `打った人格: ${name}`,
    "コマンド:",
    fence,
    command,
    fence,
    `${SUPPORT_SKILL} の「コマンドの解説」に沿って、利用者に解説してください。`,
  ].join("\n");
}
