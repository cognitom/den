import type { Args } from "../api/body.ts";
import { DenError } from "../state/errors.ts";
import { CLOSED_SHOWN } from "../state/closed-sync.ts";
import { CLOSED_ISSUES_SHOWN } from "../desk/github-desk.ts";
import { CLOSED_MAX, type ClosedQuery, ISSUE_EVENTS_MAX, ISSUE_EVENTS_SHOWN, ISSUE_ROUNDS_SHOWN, type IssueFilter } from "../desk/issue-desk.ts";
import { EVENTS_SHOWN, REPO_TIMELINE_MAX, REPO_TIMELINE_SHOWN, SESSIONS_MAX, SESSIONS_SHOWN, TIMELINE_MAX, TIMELINE_SHOWN } from "../desk/event-desk.ts";
import type { Manager } from "../manager.ts";
import { MODELS } from "../state/store.ts";
import { SPLIT_DIARY_WAIT, splitFrom } from "../desk/power-desk.ts";
import { EXPLAIN_COMMAND_MAX, SLIP_TEXT_MAX } from "../desk/question-desk.ts";
import { REREAD_SHOWN_MS } from "../transcript/transcript-read.ts";
import { FINDING_STATES, RECORD_SOURCES, FINDINGS_MAX, SUMMARY_MAX, TEXT_MAX } from "../state/findings.ts";
import { FLAG_DELAY, FLAGGED_SHOWN } from "../state/messages.ts";
import { ASK_KINDS, CHOICE_MAX, CHOICES_MAX, QUESTION_TEXT_MAX } from "../state/questions.ts";
import { groupArg } from "../config/profile.ts";
import { MEETING_REPORT_MAX } from "../report/report-shelf.ts";

const ID = { id: { type: "string", description: "人格の id" } };
/** `list_closed_issues` の `limit` の既定。 */
const CLOSED_PAGE_SHOWN = 10;
const ID_OR_REPO = { id: { type: "string", description: "人格の id。den の repos.json のリポジトリ（owner/repo）なら、そのメイン" } };
/** 「外から」の issue の扱い。`set_later`・`set_active` の説明に入れる。 */
const EXTERNAL_NOTE = "「外から」の issue は、コンソールで受け入れると Ready になる。";
/** ほかのリポジトリに立てた issue の扱い。`set_active` の説明に入れる。 */
const OTHER_REPO_NOTE =
  "ほかのリポジトリの issue は、そのリポジトリのメインがオーナーになる（コンソールからの検討の依頼もそのメインに送られる）。";
/** issue を立てずに PR だけで作るときの扱い（#723）。`set_active`・`queue_issue` の説明に入れる。 */
const PULL_NOTE =
  "issue の代わりに、自分のリポジトリの open な PR の番号も渡せる（扱いは issue と同じで、結果の kind が pull。PR がマージされるか閉じるとキューから削除される）。den も PR をキューに入れることがあり、すでに入っていれば何も変わらない。閉じた・マージした PR は conflict。den を動かしているアカウントと DEN_TRUSTED_ACCOUNTS 以外が作成した PR も conflict。";
/** オールグリーン（#1147）の意味。`set_all_green` の説明に入れる。 */
const ALL_GREEN_NOTE =
  "オールグリーンは、担当が準備を終えたと判断した PR の印で、PR ごとに持つ。立てた PR はコンソールで緑の印になり、利用者が気付く。立てられるのは人格だけで、PR の head が立てたときから変わる（新しい push）と den が外す。マージ権とは別の状態で、マージ権が付いても消えない。閉じた・マージされた PR には出ない。";
/**
 * 利用者への返事に書く範囲。`record_findings`・`set_finding` の結果の `reply_note` に添える。
 * 同梱ルールにもあるが、返事を書くときには目に入らず守られないことが多いので、結果にも置く（#1040）。
 */
export const FINDINGS_REPLY_NOTE = "利用者への返事には、修正する件数と見送る件数、仕様の向きに関わる指摘、特筆することだけを書く。指摘を 1 件ずつ並べない。レビューの実況（指摘を仕分けた、担当に送ったなど）は書かない。";
/** 指摘の状態。指摘のツールの説明に入れる。 */
const FINDING_STATES_NOTE =
  "状態は open（未定）・accepted（採用）・declined（見送り。理由の reason が要る）・fixed（修正した）・split（別 issue に。分けた先の split_to が要る）。split で split_to が null なら、利用者がコンソールで替えた直後で、issue を立てて set_finding で split_to を入れる作業が残っている。";
/** 指摘の 1 件の形。指摘のツールの説明に入れる。 */
const FINDING_SHAPE =
  "指摘は {label, ref, round, source, source_name, source_url, summary, scene, pre_existing, state, reason, split_to, at, updated_at}。pre_existing は前からある不具合（その PR の変更より前からあるもの）の指摘か。label はレビューした PR ごとに a, b, c … と続けて振る記号（回をまたいでも続け、z の次は aa。PR のない回は issue ごと）、ref は #<PR>-<label>（#570-a。PR のない回は #<issue>-<label>）のパターンの指し方で、set_finding の finding に渡す。round は何回目のレビューか。source は出どころ（skill はレビュースキル、persona は人格、user は利用者、agent はほかのエージェント、github は import_github_reviews で取り込んだ GitHub のレビュー）、source_name はその名前（agent はエージェントの名前か URL、github は書いたアカウント）、source_url は github の指摘の元の URL（ほかは null）。";
/** ロックの中の操作（`turn_on`・`turn_off`・`split`）の戻り値。そのツールの説明に入れる。 */
const STATUS_NOTE =
  "返すのは処理の後の人格の状態（list_personas の 1 行に圧縮回数 compactions を足したもの）。記録（events）とセッションの履歴（sessions）は返さないので、要るときは get_persona で取得する。";
/** 質問の扱い。質問のツールの説明に入れる。 */
const QUESTIONS_NOTE =
  "kind で種類（question・approval・notice）を選ぶ（宛先は利用者だけ）。質問（question）は、コンソールかチャットで答えてもらう。承認（approval）は、答えが「承認」の 1 つだけ。連絡（notice）は、答えるものがなく、利用者が片付けるまで残り、片付けたことは届かない。返事待ちは答えを待つ質問と承認で決まる（連絡は含めない）。コンソールで答えると、連絡係がお知らせで答えを伝え、答え済みになる。";
/** 質問の 1 件の形。質問のツールの説明に入れる。 */
const QUESTION_SHAPE =
  "質問は {id, persona, kind, text, choices, recommend, state, answer, reason, created_at, asked_at, updated_at, answered_at}。id は #q<番号>（#q12）のパターンで、den 全体の連番。kind は question（質問）・approval（承認。choices は [\"承認\"]）・notice（連絡。choices は空で、答えられない）・account（アカウント。den が Claude のサインインの期限を知らせる連絡で、人格は登録も聞き直しも取り下げもしない。list_questions では、サインインし直すプロファイルのディレクトリ profile も付く）。recommend は勧める選択肢の 1 始まりの番号（なければ null）。state は waiting（答えを待つ）・answered（答え済み）・withdrawn（取り下げ）。answer は答え済みのとき {choice（選んだ選択肢の文。なければ null）, text（自由な文。なければ null）}、ほかは null。reason は取り下げの理由。asked_at は登録か、最後に文・選択肢を聞き直した時刻（答え・取り下げでは変わらない）、updated_at は最後に変わった時刻（聞き直し・答え・取り下げ）。時刻はミリ秒。";
/** 記録を issue に関連付ける参照。コンソールのホームのツールの説明に入れる。 */
const LINK_NOTE =
  "記録を issue に関連付ける参照は、記録の URL（issue ならその issue、PR ならその PR のクローズ対象の issue）、ブランチ名の最後の / の後の番号（polar/618、fix/143。renovate/node-22 は関連付けない）、メッセージの本文・要約と質問の文に出る #<番号>・owner/repo#<番号> と URL で、見つかった issue すべてに関連付ける。リポジトリのない番号は人格のリポジトリのもの。den がキャッシュしている PR の番号はその PR のクローズ対象の issue に関連付ける。";
const QUESTION_REF = { type: "string", description: "質問の番号。#q<番号>（#q12）" };
const ANSWER_CHOICE = { type: ["string", "integer"], description: "選んだ選択肢の文か、1 始まりの番号。省略可" };
const REPO_ISSUE = {
  repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
  issue: { type: "integer", minimum: 1, description: "指摘の対象の issue の番号" },
};

// ツールの表（名前、説明、引数の形、注記）。使う側（付録 docs/spec/appendix/mcp-tools.md の 💬・🖥️・🛟）ごとに分けて持つ。

/** 人格の会話とコンソールの両方が使うツール。MCP のエンドポイントと HTTP サーバーの `/api/` の両方に出す。 */
const BOTH = [
  {
    name: "list_personas",
    description:
      "全人格の一覧とデーモンの状態を返す。awaiting_reply が true の人格は、答えを待つ質問か承認（ask_question。連絡は含めない）がある（needs は一番新しい質問か承認の「#q<番号>: <文>」、なければ null）。address は今のセッションにメッセージを送るアドレス（uds:<パス> か bridge:session_…）で、オフラインなら null。オンにし直す・ひと眠りで替わる。context_usage はコンテキストの使用量 {tokens, ratio}（ratio は上限に対する割合）で、セッションがないか、まだ応答がなければ null。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_persona",
    description:
      `1 人格の状態を返す。形は list_personas の 1 行（address とコンテキストの使用量 context_usage を含む）に圧縮回数 compactions を足したもので、turn_on の返り値と同じ。` +
      `記録（events・events_more・events_range・versions）は記録の引数（limit・after・before・until_at・oldest_first・at_order・events_only）のどれかを付けたときだけ、セッションの履歴（sessions）は sessions_limit を付けたときだけ足す。` +
      `記録は新しい順（seq の大きい順）に返し、oldest_first・at_order で並びを変えられる。` +
      `events に入るのは、その人格の記録、そのリポジトリの記録（scope が repo）、送り主か宛先がその人格の人格どうしのメッセージで、ほかの全体の記録（scope が den）は入らない。seq は den 全体の連番で、人格ごとに見ると飛ぶ。` +
      `人格どうしのメッセージは、本文（body・summary・msg_hash）のある全体の記録（kind が talk）で 1 通 1 件。送り主と宛先は from_persona・to_persona（den の外なら名前の from_name・to_name）。要約ができていれば digest（要約）・act（送った側がしていること）・flagged_at（要約のフラグ）・flaggable（フラグを付けられるか）がある。` +
      `送った・受けた・届かず・断られたは、その人格の配信の記録（direction があり、本文はない）で、message にメッセージの記録の seq がある。` +
      `events_more は、絞り込んだ結果が、返した並びの先にまだ続くか。events_range は、events に入りうる記録全体の一番古い seq と一番新しい seq。` +
      `sessions の 1 件は {session_id, url（bridge のセッション。なければ null）, started_at（分からなければ null）, ended_at} で、前のセッションは、ひと眠りか \`/clear\` でセッションが替わるたびに 1 件増え、90 日で消える。` +
      `オフラインの人格では、オンにすると再開する今のセッションを ended_at が null の 1 件として先頭に含める（sessions_limit の件数に数える）。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        after: { type: "integer", description: "この seq より新しい記録だけを返す" },
        before: { type: "integer", description: "この seq より古い記録を返す" },
        until_at: { type: "integer", description: "at がこの時刻（ミリ秒）以前の記録だけを返す" },
        oldest_first: { type: "boolean", description: "true なら古い順に limit 件まで返す（after の直後から）" },
        limit: { type: "integer", minimum: 1, maximum: EVENTS_SHOWN, description: `返す記録の件数の上限（1〜${EVENTS_SHOWN}、既定 ${EVENTS_SHOWN}）` },
        at_order: { type: "boolean", description: "true なら、at の新しい順（同じ at なら seq の大きい順）に返す。oldest_first とは一緒に使えない" },
        events_only: { type: "boolean", description: "true なら、id と記録のフィールド（events・events_more・events_range・versions）だけを返す（コンテキストの使用量などを作らない）" },
        sessions_limit: {
          type: "integer",
          minimum: 1,
          maximum: SESSIONS_MAX,
          description: `返すセッションの履歴の件数の上限（1〜${SESSIONS_MAX}、既定 ${SESSIONS_SHOWN}）。新しい順に返す`,
        },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "turn_on",
    description:
      `人格をオンにし、自動復帰の対象に戻す。オフラインなら同じセッションで再開し、エラーならプロセスを停止して同じセッションで再開する。オンライン・起動中なら何もしない。スロットが一杯なら拒否し、最終活動が最も古い人格を示す。${STATUS_NOTE}`,
    inputSchema: { type: "object", properties: ID_OR_REPO, required: ["id"] },
  },
  {
    name: "turn_off",
    description: `人格をオフにする（プロセスを停止する）。次に手で turn_on するまで自動復帰の対象にしない。セッションは残る。${STATUS_NOTE}`,
    inputSchema: { type: "object", properties: ID_OR_REPO, required: ["id"] },
  },
  {
    name: "retire",
    description: "オフラインの担当を den の人格の一覧から削除する（おいとま）。メインとオフラインでない担当は拒否する。Claude のセッションとトランスクリプトは残るが、den には戻せない。担当の名前は再び使える。",
    inputSchema: { type: "object", properties: ID, required: ["id"] },
  },
  {
    name: "split",
    description:
      `リポジトリに担当を増やす。from（引き継ぎ元）を省くとまっさらで始め、すぐに人格の状態を返す（${STATUS_NOTE}）。` +
      `from に同じリポジトリのメインか担当の id を渡すと、den が連絡係で引き継ぎ元に日記（ひと眠りの日記と同じフォーマット）を頼み、引き継ぎ元はその場で書いてそのまま動き続ける。` +
      `オフラインの引き継ぎ元は den がオンにし（スロットは超えてよい）、書き終えたらオフに戻す。このときは日記を待つ状態 {id, repo, name, group, from, from_name, asked_at} をすぐ返し（id は増やす担当の id）、` +
      `担当は日記が届いてから、その日記を最初の指示に添えて起動する（日記の人柄と文脈で話し始める）。待っている間は list_personas の daemon.splits に並ぶ。` +
      `${SPLIT_DIARY_WAIT / 60_000} 分で日記が届かなければやめ、引き継ぎ元の記録に残す。何を任せるかは、増やした後に利用者がチャットで担当に伝える。` +
      `group で Claude のプロファイルを選ぶと、そのプロファイルで動かす（引き継ぎ元のプロファイルは問わない）。` +
      `名前が空・長すぎる・使えない文字は invalid、もういる名前（日記を待っている名前も）と、リポジトリが緊急停止中のときは conflict、スロットが一杯なら slots_full。` +
      `引き継ぎ元が別のリポジトリ・まだ起動していないなら invalid、ない id は not_found、エラーなら conflict、連絡係を起動しない den（DEN_LIAISON=false）では unavailable。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
        name: { type: "string", description: "担当の名前（20 文字まで）" },
        from: {
          type: ["string", "null"],
          description: "引き継ぎ元。同じリポジトリのメインか担当の id（メインは owner/repo も可）。省くか null で、まっさらに始める",
        },
        group: {
          type: "string",
          description: "プロファイルの名前（~/.claude-<名前> の <名前>。ディレクトリではない）。省略時はリポジトリの既定。空文字は既定のプロファイル（daemon.groups の null）。選べるのは list_personas の daemon.groups",
        },
      },
      required: ["repo", "name"],
    },
  },
  {
    name: "set_later",
    description:
      `issue の「要検討」を付ける・解除し、{repo, repo_full, issue, later, work_rev} を返す。「要検討」は、利用者と決めることが残っている issue。人格が作成した issue は最初から Ready。「要検討」はアサインするかの目安で、「要検討」の issue はコンソールのイシューのタブで一覧の下にグループ化され、コンソールから検討を頼まれる。「要検討」にすると、その issue はキューから削除される。den の中だけに保存し、GitHub のラベルとアサインは変えない。den を再起動しても、issue が閉じても残る。付けられるのは open な issue だけ（閉じた issue は conflict、PR の番号やない番号は invalid）。${EXTERNAL_NOTE}「外から」の issue には、付けるのも解除するのも conflict。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
        later: { type: "boolean", description: "true で「要検討」にし、false で解除する（Ready にする）" },
      },
      required: ["repo", "issue", "later"],
    },
  },
  {
    name: "list_flagged_digests",
    description:
      `コンソールでフラグを付けた会話の要約を、フラグの新しい順に ${FLAGGED_SHOWN} 件まで返す（{digests}）。行ごとに、メッセージの記録の seq、時刻 at、送り主と宛先（from_persona・to_persona と、名前の from_name・to_name）、記録のマスクした本文 body（消えていれば null）、作り直す前の要約 digest_before（何度作り直しても、最初に作り直す前のもの）、作り直した要約 digest_after（まだ作り直していない・作っている間は null）、フラグを付けた時刻 flagged_at（ミリ秒）、今のフラグで作り直したか redone がある。フラグを付けて ${FLAG_DELAY / 1000} 秒たつと、den が要約を作り直す。要約の作り方を調べるときに使う。`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_findings",
    description: `issue のレビューの指摘を回ごとにグループ化して返す（{repo, repo_full, issue, rounds: [{round, pr, at, skill_args, approvals, findings}], findings_rev}）。approvals は、その回に import_github_reviews で取り込んだ GitHub の本文のない Approve（{account, url}）。回は古い順、回の中は記号の順。pr はその回でレビューした PR の番号（なければ null）、at はその回を記録した時刻（ミリ秒）。skill_args はスキルの回（スキルの指摘があるか、指摘のない回）の、スキルの呼び出しの引数（high 85 --include-nits など。段階とオプション）。den がトランスクリプトから、記録した人格（とそのサブエージェント）がその PR の前のスキルの回より後、その回より前に、その PR を対象に呼んだ一番新しい code-review スキルの呼び出しから引く（den がトランスクリプトを読むまでと、呼び出しがなければ null）。pr を付けると、その PR の回だけを返す。findings_rev は取得する前のリポジトリの指摘のリビジョン（list_personas の daemon.findings_rev と同じ）。${FINDING_SHAPE}${FINDING_STATES_NOTE}`,
    inputSchema: {
      type: "object",
      properties: { ...REPO_ISSUE, pr: { type: "integer", minimum: 1, description: "この PR の番号の回だけを返す。省けばすべての回" } },
      required: ["repo", "issue"],
    },
    annotations: { readOnlyHint: true },
  },
] as const;

/** 人格の会話だけから呼ぶツール。MCP のエンドポイントだけに出す。 */
const CONVERSATION_ONLY = [
  {
    name: "set_active",
    description:
      `自分がオーナーの issue を対応中にする（対応中を解除する）。{repo, repo_full, issue, kind, owner, position, working, work_rev} を返す。kind は issue の番号が issue か PR か（issue・pull）。owner はオーナーの人格（id、name）、position はオーナーのキューの中の 1 始まりの位置、working は対応中にした人格（id、name、at）の配列（0 か 1 件）。issue ごとにオーナーは 1 人格で、対応中にできるのはオーナーだけ。オーナーのいない issue を対応中にすると、自分のキューの先頭に入り、自分がオーナーになる。ほかの人格がオーナーの issue を対応中にするのは conflict。対応中を解除する（false）と、オーナーとキューはそのまま。オーナーをやめるときは unqueue_issue、ほかの人格に移すときは queue_issue を使う。issue が閉じると、キューから削除される。id は自分の id（den のツールは呼んだセッションを知らない）。自分の id は list_personas で探す。session_id が自分のセッション（環境変数 CLAUDE_CODE_SESSION_ID）と同じ行か、自分の名前（display_name と role。メインは role が null）の行の id を使う。owner/repo を渡すと、そのリポジトリのメイン。issue は自分のリポジトリのもの。対応中にできるのは open な Ready の issue と open な PR だけ（閉じた issue と「要検討」の issue は conflict、ない番号は invalid、知らない id は not_found）。${PULL_NOTE}${EXTERNAL_NOTE}「外から」の issue を対応中にするのは conflict。リポジトリが緊急停止中の間も、対応中にするのは conflict（利用者がコンソールで再開するまで待つ。解除はできる）。${OTHER_REPO_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
        active: { type: "boolean", description: "true で対応中にし、false で解除する" },
      },
      required: ["id", "issue", "active"],
    },
  },
  {
    name: "set_all_green",
    description:
      `PR のオールグリーンを立てる（取り下げる）。{repo, repo_full, pr, all_green, head, work_rev} を返す（head は立てたときの PR の head のコミットのハッシュ、取り下げたら null）。${ALL_GREEN_NOTE}` +
      "立てるときは den が PR を GitHub から取得し直して、その時点の head を残す。open でない PR、fork から出た PR、信頼するアカウントが作成していない PR は conflict、取得できなければ github_failed。取り下げは、立っていなくてもエラーにしない。" +
      "id は自分の id（list_personas で探す）で、owner/repo ならそのリポジトリのメイン。pr は自分のリポジトリの PR の番号。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        pr: { type: "integer", minimum: 1, description: "PR の番号" },
        all_green: { type: "boolean", description: "true で立て、false で取り下げる" },
      },
      required: ["id", "pr", "all_green"],
    },
  },
  {
    name: "queue_issue",
    description:
      `issue を id の人格のキュー（オーナーである issue の並び）に入れる・並べ替える・移し、set_active と同じスキーマで返す。position は 1 始まりの位置で、省けば末尾。ほかの人格がオーナーの issue なら、その人格のキューから削除して id の人格に移す。issue 単位のマージ権も新しいオーナーに移る。コンソールの「進める」でキューに入った issue も、同じように並べ替え・移せる。issue ごとにオーナーは 1 人格。id はキューに入れる人格（移すときは移す相手）の id で、owner/repo ならそのリポジトリのメイン。人格の id は list_personas で探す。issue はその人格のリポジトリのもの。入れられるのは open な Ready の issue と open な PR だけ（閉じた issue と「要検討」の issue は conflict、ない番号は invalid、知らない id は not_found）。${PULL_NOTE}${EXTERNAL_NOTE}「外から」の issue は conflict。`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "キューに入れる人格（移すときは移す相手）の id。den の repos.json のリポジトリ（owner/repo）なら、そのメイン" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
        position: { type: "integer", minimum: 1, description: "キューの中の 1 始まりの位置。省けば末尾" },
      },
      required: ["id", "issue"],
    },
  },
  {
    name: "unqueue_issue",
    description:
      "issue を id の人格のキューから削除してオーナーをやめ、set_active と同じスキーマで返す。対応中は解除され、その issue の issue 単位のマージ権も取り消される。オーナーでない issue は何もしない。ほかの人格がオーナーの issue は conflict。id と issue は set_active と同じ（キューに入れた PR の番号も削除できる）。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
      },
      required: ["id", "issue"],
    },
  },
  {
    name: "list_issues",
    description:
      "リポジトリの open な issue の状態とキューを、番号の順に返す（{id, repo, repo_full, issues_at, pulls_at, issues}）。den が 5 分ごとに GitHub から取得したキャッシュから返し、本文は返さない（本文は gh issue view で読む）。issues_at・pulls_at は issue・PR を最後に取得した時刻（ミリ秒）で、まだなければ null（issues も空）。その後の変化はまだ反映されない。立てたばかりで den がまだ取得していない issue は返らない（閉じたとは限らない）。issues は 1 件ずつ {number, title, state, labels, assignees, owner, position, working, pulls, merge}。state は ready（Ready）・later（要検討）・external（外から）。owner はオーナーの人格（id、name。なければ null）、position はそのキューの中の 1 始まりの位置（PR も含めて数える。なければ null）、working は対応中か、pulls はその issue を閉じる open な PR の番号、merge はオーナーのマージ権の許可リスト（イシュー）に入っているか（すべてのときは false）。外からの issue は {number, state} だけを返す（タイトルとラベルを読ませない。den が自分の GitHub のアカウントをまだ知らない間は、受け入れた後に書き換えられたかもしれない issue も外からにする）。タイトルに変数やコマンド置換（$VAR、$(…)）を入れて作成した issue は、den が人格の作成した issue と見分けられず外からになる。受け入れた後に、タイトルの編集か本文の編集のどちらかが 10 回を超えた issue も外からになる。" +
      EXTERNAL_NOTE +
      "絞り込みは state、owner（人格の id か owner/repo（そのメイン）。自分のキューなら自分の id）、issues（番号の配列）で、付けたものをすべて満たす issue だけを返す。repo を省くと自分のリポジトリ。id は自分の id（list_personas で探す）。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        repo: { type: "string", description: "リポジトリの短縮名か owner/repo。省くと自分のリポジトリ" },
        state: { type: "string", enum: ["ready", "later", "external"], description: "この状態の issue だけを返す" },
        owner: { type: "string", description: "この人格がオーナーの issue だけを返す（人格の id）" },
        issues: { type: "array", items: { type: "integer", minimum: 1 }, description: "この番号の issue だけを返す" },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "record_findings",
    description: `1 回のレビューの指摘をまとめて記録し、{repo, repo_full, issue, round, pr, findings, findings_rev, reply_note} を返す（reply_note は利用者への返事に書く範囲）。findings を空の配列にすると、指摘のない回を記録する。空の配列は新しい回のときだけで、前の回に足すときは invalid。round を省けば次の回（初めてなら 1）にする。前の回に足すときは、その回の番号を付ける。pr はその回でレビューした PR の番号で、1 つの回は 1 つの PR。新しい回なら、その回の PR として残す（省けば PR のない回）。前の回に足すときは省けばその回の PR のままで、付けるならその回の PR と同じ番号にする（違えば invalid）。同じリポジトリにクローズ対象の issue のない PR（クローズ対象の issue が別のリポジトリにだけある PR も）の指摘は、issue を PR の番号にして記録する。記号は PR ごとに a から振り、回をまたいでも続ける（PR のない回は issue ごと）。記録した指摘の状態は open で、set_finding で替える。${FINDING_STATES_NOTE}${FINDING_SHAPE}findings_rev はリポジトリの指摘のリビジョンで、記録するたびに増える。pr を付けた回は、マージの判定が見る。マージには、その PR のレビューが 1 回以上要る。レビューは、その PR を対象に code-review スキルを呼んだ（番号か URL を付ける）か、PR を作成した人格でもマージする人格でもない人格が pr を付けて記録した回か、PR の作成者でないアカウントの GitHub のレビューを import_github_reviews で取り込んだ回。利用者とほかのエージェントの指摘しかない回は数えない。その PR の回に未定（open）の指摘が残っていれば、マージは止まる。PR が作成される前に付いたマージ権では、その PR のすべての回を合わせて、採用（accepted・fixed・split）が 1 件もなければ、マージは止まり、その PR を通すマージ権は外れる。pre_existing を true にした指摘（前からある不具合）は、split にしても採用に数えない。`,
    inputSchema: {
      type: "object",
      properties: {
        ...REPO_ISSUE,
        round: { type: "integer", minimum: 1, description: "記録する回。省けば次の回" },
        pr: { type: "integer", minimum: 1, description: "この回でレビューした PR の番号。省けば PR のない回（前の回に足すときは、その回の PR のまま）" },
        findings: {
          type: "array",
          maxItems: FINDINGS_MAX,
          description: `この回の指摘（0〜${FINDINGS_MAX} 件）。並べた順に記号を振る。指摘がなければ空の配列`,
          items: {
            type: "object",
            properties: {
              source: { type: "string", enum: [...RECORD_SOURCES], description: "出どころ。skill はレビュースキル、persona は人格、user は利用者、agent はほかのエージェント（人格ではない Claude のセッション）" },
              source_name: { type: "string", maxLength: TEXT_MAX, description: "出どころの名前（スキルの名前や人格の名前）。agent では要り、エージェントの名前か URL。ほかは任意" },
              summary: { type: "string", maxLength: SUMMARY_MAX, description: "一行の要約" },
              scene: { type: "string", maxLength: TEXT_MAX, description: "起きる場面（どんな入力や状態で、どうなるか）。任意" },
              pre_existing: { type: "boolean", description: "前からある不具合（その PR の変更より前からあるもの）の指摘なら true。省けば false" },
            },
            required: ["source", "summary"],
          },
        },
      },
      required: ["repo", "issue", "findings"],
    },
  },
  {
    name: "import_github_reviews",
    description: `PR の GitHub のレビュー（行ごとの指摘と、レビュー全体へのコメント）のうち、まだ取り込んでいないものを、issue のレビューの指摘の 1 つの回として取り込み、{repo, repo_full, issue, round, pr, author, findings, approvals, findings_rev, reply_note} を返す（reply_note は利用者への返事に書く範囲）。本文のない Approve は指摘にせず、その回の approvals（{account, url}。出したアカウントとレビューの URL）に含める。ほかに取り込む指摘がなければ、指摘のない回になる。den が GitHub から取得する。PR の会話欄のコメント、書きかけのレビュー、ほかの指摘への返事、本文のない Approve 以外の本文のないレビューは取り込まない。1 回の呼び出しで見つけた新しいもの（Approve も）を 1 つの回（pr はこの PR）にし、同じもの（元の URL が同じもの）は 2 度取り込まない。取り込むものがなければ回を作らず、round は null、findings と approvals は空。指摘の出どころは github、source_name は書いたアカウント、source_url は元の URL、summary は本文の最初の行、scene は行ごとの指摘のファイルと行と本文（GitHub の Markdown のまま）。author は PR の作成者のアカウント。GitHub には書き戻さない（スレッドの解決も返信もしない）。取り込んだ指摘の状態は open で、ほかの指摘と同じく set_finding で決める。PR の作成者でないアカウントのレビュー（本文のない Approve も）を取り込んだ回は、マージの判定のレビューに数える（どの人格が取り込んでも）。issue と pr の決め方は record_findings と同じ（クローズ対象の issue のない PR は issue を PR の番号にする）。取得できなければ github_failed。${FINDING_SHAPE}`,
    inputSchema: {
      type: "object",
      properties: {
        ...REPO_ISSUE,
        pr: { type: "integer", minimum: 1, description: "レビューを取り込む PR の番号" },
      },
      required: ["repo", "issue", "pr"],
    },
  },
  {
    name: "set_finding",
    description: `レビューの指摘の状態を替え、{repo, repo_full, issue, finding, findings_rev, reply_note} を返す（issue は指摘のある issue。reply_note は利用者への返事に書く範囲）。finding は #<PR>-<記号>（#570-b）。PR のない回の指摘は #<issue>-<記号>。${FINDING_STATES_NOTE}reason と split_to は付けた値に置き換え、省けば削除する。split_to は split のときだけ付け、指摘のある issue 自身は指せない。ない指摘（ほかの PR の記号も）は not_found。findings_rev はリポジトリの指摘のリビジョンで、替えるたびに増える。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: REPO_ISSUE.repo,
        finding: { type: "string", description: "指摘の指し方。#<PR>-<記号>（#570-b）、PR のない回の指摘は #<issue>-<記号>" },
        state: { type: "string", enum: [...FINDING_STATES] },
        reason: { type: "string", maxLength: TEXT_MAX, description: "理由。declined では要る" },
        split_to: { type: "string", description: "分けた先の issue（#<番号> か owner/repo#<番号>）。split では要る。指摘のある issue 自身は不可" },
      },
      required: ["repo", "finding", "state"],
    },
  },
  {
    name: "ask_question",
    description: `利用者への質問・承認・連絡を登録し、{repo, question, questions_rev} を返す。${QUESTIONS_NOTE}question を付けると新しく登録せず、答えを待つ自分のその質問の文と選択肢を置き換えて聞き直す（答え済み・取り下げとほかの人格の質問は conflict、ない番号は not_found。kind は付ければ置き換え、省けば元の種類のまま）。新しく登録するとき、kind は省けば question。approval と notice には choices と recommend を付けない（付けると invalid）。choices は選択肢の文の配列（${CHOICES_MAX} 件まで、一行で重複しない）で、省けば自由な文で答えてもらう。recommend は勧める選択肢の 1 始まりの番号を 1 つ（コンソールのバッジで「おすすめ」と示す。選択肢のない質問に付けると invalid）。聞き直しでは付けた値に置き換え、省けば削除する。${QUESTION_SHAPE}id は自分の id（den のツールは呼んだセッションを知らない。list_personas で探す）。questions_rev はリポジトリの質問のリビジョンで、替えるたびに増える。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        text: { type: "string", maxLength: QUESTION_TEXT_MAX, description: "質問の文" },
        kind: { type: "string", enum: [...ASK_KINDS], description: "種類。question（質問）・approval（承認）・notice（連絡）。省けば question" },
        choices: { type: "array", maxItems: CHOICES_MAX, items: { type: "string", maxLength: CHOICE_MAX }, description: "選択肢の文の配列。省略可" },
        recommend: { type: "integer", minimum: 1, maximum: CHOICES_MAX, description: "勧める選択肢の 1 始まりの番号（1 つだけ）。省略可" },
        question: { ...QUESTION_REF, description: "聞き直す質問の番号（#q12）。省けば新しく登録する" },
      },
      required: ["id", "text"],
    },
  },
  {
    name: "list_my_questions",
    description: `答えを待つ自分の質問（waiting）を番号の順に返す（{id, questions, questions_rev}）。${QUESTION_SHAPE}`,
    inputSchema: { type: "object", properties: ID_OR_REPO, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_merge_rights",
    description:
      "自分に許されているマージを返す（{id, mode, pulls_at, items}）。mode は none（なし）・issues（イシュー。許可リストの番号ごと）・all（すべて）。issues のときは、呼んだときに den がリポジトリの PR を GitHub から取得し直すので、出したばかりの PR も並ぶ（取得できないか数秒で終わらなければ、前に取得した結果で返す）。pulls_at は den がリポジトリの PR を最後に取得した時刻（ミリ秒）。まだ取得していなければ null で、items の pr も null（PR か issue か分からない）。issues のときだけ、items に 1 件ずつ {number, pr, pulls, text} を返す。number は許可リストの番号、pulls はその issue を閉じる open な PR の番号（number が PR そのもの（pr が true）なら、open で信頼するアカウントが作成したときだけその PR）、text は「#1107 → PR #1108」のような 1 行。mode が all ならマージ権があり、none ならない。issues のときは、その PR の番号か、その PR が閉じる issue の番号を items から探す。レビューと指摘は返さない。マージを止めるかは den が gh pr merge のときに判定する。id は自分の id（den のツールは呼んだセッションを知らない。list_personas で探す）。",
    inputSchema: { type: "object", properties: ID_OR_REPO, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "record_answer",
    description: `チャットで答えをもらったか、話の流れで答えが出た自分の質問を答え済みにし、ask_question と同じスキーマで返す。text に答えの要約を書き、選択肢を選んでもらったなら choice も付ける。承認は choice に 1（承認）を付ける（choice のない承認は invalid）。答え済み・取り下げとほかの人格の質問は conflict、ない番号は not_found、連絡は invalid。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        question: QUESTION_REF,
        choice: ANSWER_CHOICE,
        text: { type: "string", maxLength: QUESTION_TEXT_MAX, description: "答えの要約" },
      },
      required: ["id", "question", "text"],
    },
  },
  {
    name: "withdraw_question",
    description: "もう聞かなくてよくなった自分の質問を取り下げ、ask_question と同じスキーマで返す。理由（reason）が要る。答え済み・取り下げとほかの人格の質問は conflict、ない番号は not_found。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        question: QUESTION_REF,
        reason: { type: "string", maxLength: QUESTION_TEXT_MAX, description: "取り下げる理由" },
      },
      required: ["id", "question", "reason"],
    },
  },
  {
    name: "record_slip",
    description: `自分の失敗と頼まれていない操作を、短い文で自分の記録に残し、{id, seq, at, text} を返す（seq は記録の seq、text は残した文）。記録はコンソールの記録に目立つ形で出る。text は何をしたかを 1 文で（${SLIP_TEXT_MAX} 文字まで。改行は空白にする。issue や PR は #<番号> で書く）。id は自分の id（den のツールは呼んだセッションを知らない。list_personas で探す）。空の text は invalid、知らない id は not_found。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        text: { type: "string", maxLength: SLIP_TEXT_MAX, description: "何をしたかの 1 文" },
      },
      required: ["id", "text"],
    },
  },
  {
    name: "save_diary",
    description:
      "日記（引き継ぎ）を保存し、{id, file, canon_file, usable, split?} を返す。スキル /den:oyasumi と hikitsugi が使う（ほかでは呼ばない）。保存は den diary と同じ。ひと眠りは頼まない。usable はひと眠りに使えるか（den のひと眠りの通知も、利用者の /den:oyasumi もなければ false）。split は引き継ぎの日記の受け取りキー（den の依頼にあるもの）で、付けると増やす担当に渡す。id と session は、スキルのスクリプトの whoami が出す自分の id と自分のセッション（CLAUDE_CODE_SESSION_ID）。session が den の人格のセッションでなければ not_found、id の人格の今のセッションでなければ conflict。まだセッションのない人格と空の日記は invalid、知らない id は not_found。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID,
        session: { type: "string", description: "自分のセッションの id（CLAUDE_CODE_SESSION_ID）" },
        text: { type: "string", description: "日記の本文（Markdown）" },
        split: { type: "string", description: "引き継ぎの日記の受け取りキー。省略可" },
      },
      required: ["id", "session", "text"],
    },
  },
  {
    name: "open_small_meeting",
    description:
      "🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。利用者との相談から、共有のメモリを直す小さな会議を開き、get_meeting と同じスキーマ {frequency, last_at, next_at, running, last_result, memory_capacity} に、依頼を送った参加者の id（participants）を足して返す。会議の間は、write_shared_memory・remove_memory・propose_core_rule で、いくつの項目でも書き換え・削除・追加できる。topic は相談の中身。participants は、項目を学んだ元の人格に聞きたいときだけ渡す参加者の人格の id（項目の from_repo・from_persona から選ぶ。省略か空で、参加者なし）。item は、直す項目を 1 つに決めたときだけ渡す共有のメモリの項目の名前（省略可）。den がオフラインの参加者をオンにし（スロットを超えてよい）、連絡係で議題を伝える。提出は集めない。進め方はスキル den:meeting の「小さな会議」。finish_meeting で終える。定期の会議の前回に数えない（last_at・next_at・last_result を替えない）。id はサポートの id（_support。ほかは invalid）。id の並びでない participants・サポートを含む participants・空の topic・文字列でない item は invalid、知らない参加者とない項目は not_found、会議中なら conflict。会議・連絡係・共有のメモリのない den では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        participants: { type: "array", items: { type: "string" }, description: "参加者の人格の id（項目を学んだ元の人格に聞きたいときだけ。省略可）" },
        item: { type: "string", description: "直す共有のメモリの項目の名前（1 つに決めたときだけ。省略可）" },
        topic: { type: "string", description: "相談の中身（何をどう直したいか）" },
      },
      required: ["id", "topic"],
    },
  },
  {
    name: "finish_meeting",
    description:
      `会議の議長の 🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。会議を終え、足した共有のメモリの数（added）・リポジトリのメモリに戻した数（restored）・削除した元のメモリの数（removed）を前の会議の結果に書いて（小さな会議では書かない）、get_meeting と同じスキーマ {frequency, last_at, next_at, running, last_result, memory_capacity} で返す。den が各リポジトリの MEMORY.md の共有のメモリの行をそろえ、会議のためにオンにした人格をオフに戻す。report は会議の記録の本文（Markdown。書き方はスキル den:meeting の「記録」）で、den がフロントマター（種類 meeting・定期の会議か小さな会議か・日時）と見出しを付けて設定の reports/ に置き、コンソールの「レポート」に並べる。置いたファイル名を report に返す（置けなければ返さず、記録に残す）。id はサポートの id（_support。ほかは invalid）。数は 0 以上の整数。文字列でないか空白だけか ${MEETING_REPORT_MAX} 文字を超える report は invalid（会議は終えない）。会議中でなければ conflict。`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        added: { type: "integer", minimum: 0, description: "共有のメモリに足した項目の数" },
        restored: { type: "integer", minimum: 0, description: "共有から削除してリポジトリのメモリに戻した項目の数" },
        removed: { type: "integer", minimum: 0, description: "共有に残すと決めて削除した、元のメモリのファイルの数" },
        report: { type: "string", description: "会議の記録の本文（Markdown）" },
      },
      required: ["id", "added", "restored", "removed", "report"],
    },
  },
  {
    name: "remove_memory",
    description:
      "会議の議長の 🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。メモリのファイルを 1 つ消し、{path, lines_removed, memory_capacity} を返す。path はメモリの置き場所（~/.config/den/memory/）からの相対で、_shared/<名前>.md（共有のメモリの項目。各リポジトリの MEMORY.md のその行も消し、lines_removed に数を返す）か、<短縮名>/<名前>.md（リポジトリのメモリの項目のファイル。MEMORY.md のその行は Edit で消す。lines_removed は 0）。moved は、共有の項目をほかの場所（プラグインの指示・rules/・スキル・コマンドフィルター）に移したので消すときだけ true にする。den がその場でメモリの容量を 1 下げる。役目が終わった項目・まとめた項目・リポジトリに戻す項目では付けない。_shared/ でない path に付けると invalid。memory_capacity は消した後の容量。コアルールの共有の項目は消さない（conflict）。MEMORY.md とほかのパターンは invalid、ないファイルは not_found、会議中でなければ conflict。id はサポートの id（_support。ほかは invalid）。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        path: { type: "string", description: "メモリの置き場所からの相対パス。_shared/<名前>.md か <短縮名>/<名前>.md" },
        moved: { type: "boolean", description: "共有の項目をほかの場所に移したので消すなら true。省略可（false）" },
      },
      required: ["id", "path"],
    },
  },
  {
    name: "write_shared_memory",
    description:
      "会議の議長の 🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。共有のメモリの項目（~/.config/den/memory/_shared/<name>.md）をフロントマターごと書き、各リポジトリの MEMORY.md の行をそろえて、{name, created, count, capacity} を返す。今ある項目は書き換え（作成した時刻と、付けなかった from_repo・from_persona は残す）、ない項目は足す（created が true）。count は書いた後の項目の数、capacity はメモリの容量。足すときに、項目の数が容量に達していれば conflict（代わりに消す項目を remove_memory で削除してから足す）。コアルールの項目は書き換えない（conflict。直すときは propose_core_rule）。name は英数字と _・-（MEMORY は除く。ほかは invalid）。会議中でなければ conflict。id はサポートの id（_support。ほかは invalid）。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        name: { type: "string", description: "項目の名前（ファイル名から .md を除いたもの）" },
        title: { type: "string", description: "タイトル" },
        description: { type: "string", description: "要点。場面とすることを 1 節で" },
        type: { type: "string", enum: ["feedback", "user"], description: "種類" },
        text: { type: "string", description: "本文（Markdown）。feedback なら、続けて **Why:** と **How to apply:** の行" },
        from_repo: { type: "string", description: "昇格した元の短縮名。省略可" },
        from_persona: { type: "string", description: "昇格した元の人格の id。省略可" },
      },
      required: ["id", "name", "title", "description", "type", "text"],
    },
  },
  {
    name: "propose_core_rule",
    description:
      "会議の議長の 🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。共有のメモリのコアルールの項目の直しの案を出し、{name, question} を返す。den が案を置き、利用者への承認（kind が approval）をサポートの名前で登録する。question はその承認の番号（#q12）。同じ項目の承認を待つ前の案があれば、その承認を新しい案で聞き直す。利用者がコンソールで承認すると、den が項目を案に入れ替える（作成した時刻と、付けなかった from_repo・from_persona は残す）。承認は record_answer で答え済みにできない（conflict）。取り下げると案は消える。引数は write_shared_memory と同じ。ない項目は not_found、コアルールでない項目は conflict、会議中でなければ conflict。承認の文は ask_question で聞き直せない（conflict。案を直すときは出し直す）。利用者が項目を消すかコアルールから外すと、den が承認を取り下げる。id はサポートの id（_support。ほかは invalid）。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        name: { type: "string", description: "コアルールの項目の名前" },
        title: { type: "string", description: "タイトル" },
        description: { type: "string", description: "要点。場面とすることを 1 節で" },
        type: { type: "string", enum: ["feedback", "user"], description: "種類" },
        text: { type: "string", description: "本文（Markdown）。feedback なら、続けて **Why:** と **How to apply:** の行" },
        from_repo: { type: "string", description: "昇格した元の短縮名。省略可" },
        from_persona: { type: "string", description: "昇格した元の人格の id。省略可" },
      },
      required: ["id", "name", "title", "description", "type", "text"],
    },
  },
] as const;

/** コンソールだけが使うツール。HTTP サーバーの `/api/` だけに出す。 */
const PANEL_ONLY = [
  {
    name: "set_merge",
    description:
      "コンソールの内部用。会話では呼ばない。人格のマージ権を付ける・取り消し、変更後のマージ権（{mode, issues, rev}。rev は変わるたびに増えるリビジョン）を返す。none は許さない、issues は許可リストの issue のどれかをクローズ対象の issue に含む PR だけ、all は人格のリポジトリの PR なら何でもマージを許す。issues には PR の番号も入れられ、信頼するアカウントが作成した PR ならその PR を通す（ほかのアカウントの PR は invalid）。issues の許可リストが空なら何もマージさせない。どのマージ権でも、レビューのない PR はマージさせない。PR が作成される前に付けたマージ権は、その PR のレビューに採用した指摘が 1 件もなければ、マージを止めて、その PR を通す分（all なら全部、issues ならその PR を通す番号）を取り消す。PR が作成された後に付けたマージ権は、指摘を見ずに通す。issues は閉じた issue を 1 つずつ許可リストから削除し、すべて削除されたら none に戻る。all はオフラインになったときとひと眠りしたときに none に戻る。den を再起動しても none に戻る。mode と issues の代わりに add_issue か remove_issue を付けると、今の値に issue を 1 件足す（none・all からはその issue だけの issues にする）か削除する（削除して 0 件なら none）。add_issue は、id によらず、その issue のオーナーに付ける。オーナーがいなければ、id の人格のキューの末尾にも入れる。返すのは id の人格のマージ権。",
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        mode: { type: "string", enum: ["none", "issues", "all"] },
        issues: { type: "array", items: { type: "integer", minimum: 1 }, description: "mode が issues のときの issue の番号。空でもよい" },
        add_issue: { type: "integer", minimum: 1, description: "今のマージ権に足す issue の番号。mode・issues の代わりに使う" },
        remove_issue: { type: "integer", minimum: 1, description: "今のマージ権から削除する issue の番号。mode・issues の代わりに使う" },
      },
      required: ["id"],
    },
  },
  {
    name: "accept_issue",
    description:
      "コンソールの内部用。会話では呼ばない。「外から」の issue（人格以外が作成した issue と、受け入れた後に外からタイトルか本文を編集された issue）を受け入れて Ready にし、{repo, repo_full, issue, later, work_rev} を返す。受け入れられるのは open な「外から」の issue だけ（「外から」でない issue と閉じた issue は conflict、PR の番号やない番号は invalid）。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
      },
      required: ["repo", "issue"],
    },
  },
  {
    name: "request_review",
    description:
      "コンソールの内部用。会話では呼ばない。「要検討」の issue の検討を、その issue を作成した人格が同じリポジトリの人格ならその人格に、ほか（ほかのリポジトリの人格が作成したか、分からないとき）はリポジトリのメインに頼み、{repo, repo_full, issue, persona} を返す。persona は頼んだ人格（id、name）。オフラインならオンにし、連絡係がお知らせで伝える。issue は「要検討」のまま。頼めるのは open な「要検討」の issue だけ（「要検討」でない issue と閉じた issue は conflict、PR の番号やない番号は invalid）。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
      },
      required: ["repo", "issue"],
    },
  },
  {
    name: "advance_issue",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「進める」。Ready の issue か、信頼するアカウントが作成した open な PR を persona の人格のキューの末尾に入れてオーナーにし、{repo, repo_full, issue, persona, position, work_rev} を返す。persona は入れた人格（id、name）、position はそのキューの中の位置。オフラインならオンにし、連絡係がお知らせで作業を依頼する。対応中の issue があっても割り込まない。入れられるのはオーナーのいないものだけ（「外から」「要検討」の issue、信頼するアカウントが作成していない PR、オーナーのいるもの、閉じたものは conflict、ない番号は invalid）。persona がリポジトリの人格でなければ invalid。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue か PR の番号" },
        persona: { type: "string", description: "キューに入れる人格の id。owner/repo なら、そのメイン" },
      },
      required: ["repo", "issue", "persona"],
    },
  },
  {
    name: "stop_issue",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「停止」。キューにある issue か PR（対応中も含む）をキューから削除してオーナーなしに戻し（issue は Ready になり、PR は open のまま）、マージ権の許可リストからも削除して、{repo, repo_full, issue, persona, work_rev} を返す。persona はオーナーだった人格（id、name）で、連絡係がお知らせで、その作業を止めるように伝える（PR なら、クローズするかを利用者に聞くようにも伝える）。人格はオンのままで、オフラインならオンにせず、次にオンラインになったときに伝える。オーナーのいないものは conflict。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue か PR の番号" },
      },
      required: ["repo", "issue"],
    },
  },
  {
    name: "emergency_stop",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「緊急停止」。リポジトリのオンラインの人格を全員、裏で動かしているコマンドも含めて止め（docker のコンテナは止めない）、オフラインの人格も含めてマージ権を外してから、同じセッションでオンに戻して、{repo, repo_full, stopped, personas, failed} を返す。再開するまで、作業の依頼と「手が止まっています」のお知らせを配信せず、set_active で対応中にするのと、ひと眠りと、担当を増やすのを断る。オフラインの人格はオンにせず、残した裏のコマンドだけを止める。停止中にもう一度呼ぶと、同じことをやり直す（オンラインの人格がいなくても、残ったコマンドを止める）。failed は止めきれなかったか、オンに戻せなかった人格（id、name、message）。停止中でなく、オンラインの人格もいなければ conflict。",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" } },
      required: ["repo"],
    },
  },
  {
    name: "emergency_resume",
    description:
      "コンソールの内部用。会話では呼ばない。緊急停止の「再開」。緊急停止中のリポジトリを元に戻し、取っておいた作業の依頼を配信して、{repo, repo_full, stopped} を返す。マージ権は付け直さない。緊急停止中でなければ何もしない。",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" } },
      required: ["repo"],
    },
  },
  {
    name: "ask_nap",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「ひと眠り」。オンラインの人格に、連絡係で自動のひと眠りと同じ文（「den から、ひと眠りの頃合いです。作業の切れ目で /den:oyasumi してください。」）を送って、{id, name} を返す。人格は作業の切れ目で /den:oyasumi する（すぐには眠らない）。自動のひと眠りの条件は見ず、対応中の issue があっても頼む。配信したら、記録に「おやすみなさいの声をかけた」を残す。配信する前に人格がひと眠りしたかオフラインになったら、配信せずに破棄する。オンラインでない人格は conflict。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: { ...ID_OR_REPO },
      required: ["id"],
    },
  },
  {
    name: "ask_nap_all",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「ひと眠り（全員）」。サポートを含む全人格に ask_nap と同じひと眠りを頼み、{now, later} を返す。オンラインと接続中の人格には今すぐ連絡係で送る（now はその数）。セッションのあるオフラインの人格には依頼を取っておき、次に手でオンにするか自動復帰で同じセッションを再開したときに送る（later はその数。取っておいた依頼は den を起動し直しても残り、届けるまで一覧の nap_held が true になる。新しいセッションに替わったら捨てる）。エラーの人格とセッションのない人格には頼まない。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "set_model",
    description:
      `コンソールの内部用。会話では呼ばない。コンソールの人格のメニューの「モデル」。人格のモデルを model（${Object.keys(MODELS).join("・")}。null はプロファイルの既定のモデル）にする。指定は保存するだけで、動いているセッションには触らない。新しいセッションを起動するときに渡すので、次のひと眠りから効き、その後のひと眠りでも続く。選べないモデルは invalid。${STATUS_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        model: { type: ["string", "null"], enum: [...Object.keys(MODELS), null], description: "モデル。null でプロファイルの既定のモデル" },
      },
      required: ["id", "model"],
    },
  },
  {
    name: "get_issue",
    description:
      "コンソールの内部用。会話では呼ばない。issue か PR を 1 件、GitHub から取得して {number, kind, title, body, body_html, state, labels, author, created_at, updated_at, url} を返す。kind は issue か pull。body は本文で、GitHub の Markdown のまま。body_html は GitHub がレンダリングした本文の HTML で、危ないものは GitHub が取り除いてある。非公開のリポジトリの添付画像は署名つきの URL（private-user-images.githubusercontent.com/...?jwt=...）で、作成されてから 5 分だけ使える。state は open か closed で、マージした PR は merged、labels はラベルの名前の配列、author は作成した人の GitHub のアカウント（取得できなければ null）、created_at と updated_at はエポックからのミリ秒（取得できなければ null）。「外から」「要検討」の issue と閉じた issue・PR も返す。ない番号は invalid、GitHub から取得できないか 10 秒でタイムアウトしたら github_failed。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue か PR の番号" },
      },
      required: ["repo", "issue"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_work",
    description:
      `コンソールの内部用。会話では呼ばない。den が 5 分ごとに GitHub から取得したキャッシュから、リポジトリの open な issue と PR と、閉じた PR（マージ済みと、マージせずに閉じたもの）を返す。issue の external は「外から」（人格以外が作成して、まだ受け入れていない issue と、受け入れた後に外からタイトルか本文を編集された issue）か、later は「要検討」（set_later）か、owner はオーナーの人格（id、name。なければ null）、position はそのキューの中の 1 始まりの位置（なければ null）、working は対応中にした人格（set_active。id、name、at）の配列（0 か 1 件）、author は作成した人の GitHub のアカウント（取得できなければ null）、created_by は作成した人格（id、name。人格が作成したと分からなければ null）、colleague はコラボレーター（den を動かしている GitHub のアカウント以外の人）が作成した issue の作者（login、avatar_url。プロフィール画像の URL で、取得できなければ null。人格・den を動かしているアカウントが作成した issue と、作者が分からない issue は null）。queues は人格の id ごとのキュー（オーナーである issue と PR の番号の配列）、queue_pulls はそのうち PR の番号（issue を作成せずに PR だけで作るもの。小さい順）。open な PR（pulls）にも owner・position・working が issue と同じスキーマである（キューに入れていなければ null・null・空）。open な PR の created_by は作成した人格（issue と同じスキーマ。人格が作成したと分からなければ null）。PR（pulls と closed_pulls）は、ドラフトの PR なら draft: true がある（ドラフトでなければない）。ベースブランチがデフォルトブランチ以外の PR には non_default_base（ベースブランチ）がある（ほかの PR にはない）。PR の base はベースブランチ（取得できなければない）。対応中の open な PR（対応中の issue をクローズ対象の issue に含む PR と、対応中の PR）と、最近マージされた PR には、diff（変更の行数）がある（ほかの PR にはない）。diff は {many_files: false, added, removed, kinds, excluded}（added・removed は対象外フォルダ（list_repos の excluded_dirs）とロックファイルを除いた行数、kinds はその拡張子ごとの内訳 {name, added, removed}、excluded は対象外フォルダの下の行数 {added, removed}）。ファイルが 100 を超える PR は {many_files: true, added, removed} だけで、分けない全体の行数（取得できなければ diff がない）。閉じた PR（closed_pulls）は、閉じた時刻（closed_at）の新しい順に直近の ${CLOSED_SHOWN} 件まで。閉じた PR は den.db に保存した分から返し、呼ばれたときに GitHub からは取得しない（過去の分を保存し終えるまでは、保存した分だけ）。rereads は、人格が本文かタイトルを書き換えた issue と PR の番号ごとの、最後の書き換えの連番（書き換えるたびに増える。直近の ${REREAD_SHOWN_MS / 60_000} 分の分だけ）。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
      },
      required: ["repo"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "refresh_work",
    description:
      "コンソールの内部用。会話では呼ばない。リポジトリの issue と PR を、5 分ごとの取得を待たずに GitHub から取得し直し、list_work と同じものを返す。人格がオフラインのリポジトリも取得する。issue か PR のどちらかを取得できないか、10 秒でタイムアウトしたら github_failed（取得は続け、終われば list_work に反映する）。ない短縮名は not_found。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
      },
      required: ["repo"],
    },
  },
  {
    name: "list_closed_issues",
    description: `コンソールの内部用。会話では呼ばない。リポジトリのクローズした issue と、クローズ対象の issue がこのリポジトリにないクローズした PR を、クローズした時刻の新しい順に返す（{repo, repo_full, work_rev, issues, more}）。issues の 1 件は {number, kind, title, closed_at, state_reason, pull_state, owner, pulls, diff}。kind は issue か pull（PR）、state_reason は issue のクローズの理由（completed は完了、見送りと重複は not_planned。理由が分からないものと PR は null）、pull_state は PR の状態（merged か closed。issue は null）、owner はクローズしたときのオーナーの人格（id、name。分からなければ null。もういない人格は name が null）、pulls はその issue をクローズ対象にする、クローズした PR（{number, state（merged・closed）, url}。番号の順。PR は空）、diff はマージした PR の変化量（list_work の diff と同じスキーマ。issue はそれをクローズしたマージ済みの PR の分を足したもの。マージした PR がないものと、state_reason が not_planned の issue と、取得できなかったものにはない）。more はその先（古い側）にまだあるか。続きは、返った一番古いものの closed_at と number を before と before_number に付けて取得する。den.db に保存した分から返し、呼ばれたときに GitHub からは取得しない（過去の分を保存し終えるまでは、保存した分だけ）。work_rev は list_work と同じで、変化すると増える。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
        limit: { type: "integer", minimum: 1, maximum: CLOSED_MAX, description: `返す件数の上限（1〜${CLOSED_MAX}、既定 ${CLOSED_PAGE_SHOWN}）` },
        before: { type: "integer", description: "closed_at がこの時刻（ミリ秒）より前のものから返す" },
        before_number: { type: "integer", description: "before と一緒に使う。closed_at が before と同じで番号がこれより小さいものも返す" },
      },
      required: ["repo"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_timeline",
    description: `コンソールの内部用。会話では呼ばない。コンソールのホームのタイムライン。全リポジトリの人格（メイン・担当・サポート。オンラインかによらない）の記録（人格どうしのメッセージは、送り主か宛先がその人格のメッセージの記録を 1 通 1 件で返し、配信の記録は返さない。den の記録「おやすみなさいの声をかけた」は除く）と、リポジトリの記録と全体の記録を、新しい順（seq の大きい順）に limit 件（1〜${TIMELINE_MAX}、既定 ${TIMELINE_SHOWN}）まで返す（{events, more, latest}）。before を付けると、その seq より古いものを返す（追加読み込み。続きは返った一番古い seq を付ける）。記録は get_persona の記録に、persona（人格の id）、persona_name（絵文字のない名前）（どちらもリポジトリと全体の記録は null）、repo（リポジトリの短縮名。全体の記録は null）、issues（関連付けた issue。owner/repo#<番号> の配列で、リポジトリ、番号の順）を足したもの。メッセージの記録には、配信の記録から決めた配信の状態 status（delivered・undelivered・refused・sent）も足す。${LINK_NOTE}more は返さなかった古い記録がまだあるか、latest は取得する前の den 全体の一番新しい記録の seq。変化は /api/events の home のイベントで配信する。`,
    inputSchema: {
      type: "object",
      properties: {
        before: { type: "integer", description: "この seq より古い記録を返す" },
        limit: { type: "integer", minimum: 1, maximum: TIMELINE_MAX, description: `返す件数の上限（1〜${TIMELINE_MAX}、既定 ${TIMELINE_SHOWN}）` },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_repo_timeline",
    description: `コンソールの内部用。会話では呼ばない。リポジトリ 1 つ分の記録。メンバー全員（メインと担当。オンラインかによらない）の記録と、リポジトリの記録と、全体の記録（リポジトリを登録した時刻以後のもの）を、新しい順（seq の大きい順）に limit 件（1〜${REPO_TIMELINE_MAX}、既定 ${REPO_TIMELINE_SHOWN}）まで返す（{repo, events, more, versions}）。before を付けると、その seq より古いものを返す（追加読み込み。続きは返った一番古い seq を付ける）。記録は get_persona の記録に、persona（人格の id。リポジトリと全体の記録とメッセージの記録は null）を足したもの。人格どうしのメッセージは、送り主か宛先がメンバーのメッセージの記録を 1 通 1 件で返し、送り主と宛先（from_persona・to_persona、den の外なら名前の from_name・to_name）と、配信の記録から決めた配信の状態 status（delivered・undelivered・refused・sent）がある。配信の記録は返さない。more は返さなかった古い記録がまだあるか、versions は記録と同時に読んだリビジョン。変化は /api/events に repo を付けて接続し、repo のイベントで受信する。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
        before: { type: "integer", description: "この seq より古い記録を返す" },
        limit: { type: "integer", minimum: 1, maximum: REPO_TIMELINE_MAX, description: `返す件数の上限（1〜${REPO_TIMELINE_MAX}、既定 ${REPO_TIMELINE_SHOWN}）` },
      },
      required: ["repo"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_working_issues",
    description: `コンソールの内部用。会話では呼ばない。コンソールのホームの対応中の issue。全リポジトリの、オンラインの人格が対応中にした（set_active）issue を（オフラインの人格の対応中は返さない。対応中は外さない）、リポジトリの短縮名、番号の順に返し、その後ろに、オーナーのいた issue のうち最近クローズしたイシュー（全リポジトリで、クローズした時刻の新しい順に ${CLOSED_ISSUES_SHOWN} 件まで）を同じスキーマで足す（{issues}）。issue ごとに {repo, repo_full, issue, kind, title, url, owner, working, closed_at, state_reason, pull_state, draft, pulls, events, events_more, questions, findings, findings_more}。kind は issue か pull（issue を作成せずにキューに入れた PR。url は PR の URL、pulls は空、記録と質問は PR 自身の番号で関連付ける。クローズした PR も最近クローズしたイシューに出る）、pull_state は kind が pull のイシューの状態（対応中は open、クローズしたものは merged か closed。分からなければ null。kind が issue のイシューは null）、draft は対応中の kind が pull のイシューがドラフトの PR か（最近クローズしたイシューと kind が issue のイシューは false）。kind が pull のイシューのベースブランチがデフォルトブランチ以外なら non_default_base（ベースブランチ。キャッシュから。ほかにはない）。kind が pull で、open かマージされたイシューには diff（変更の行数。list_work の PR の diff と同じスキーマ。キャッシュになければない）。title はキャッシュのタイトル（なければ null）、owner はオーナーの人格（id、name。クローズした issue ではクローズしたときのオーナー）、working は対応中にした人格（id、name、at）の配列（クローズした issue では空）、closed_at はクローズした issue なら den がクローズしたと知った時刻（対応中なら null）、state_reason はクローズした issue の GitHub のクローズの理由（completed は完了、見送りと重複は not_planned。理由が分からないものと対応中は null）、pulls はその issue をクローズ対象の issue に含む PR（{number, state（open・merged・closed）, url}。ブランチの記録も関連付ける PR は branch（ブランチ名）も（kind が pull のイシューも同じ。fork の PR とデフォルトブランチからの PR にはない）。ベースブランチがデフォルトブランチ以外の PR は、キャッシュから non_default_base も。対応中の open な PR と最近マージされた PR は、キャッシュから diff（同上）も。den がキャッシュしている open な PR と直近にクローズした PR から。番号の順）、events は関連付けた記録（list_timeline と同じスキーマから repo と issues を除いたもの。オフラインの人格のものも。人格どうしのメッセージはメッセージの記録で 1 通 1 件。配信の記録の参照は、指すメッセージの記録のものとして関連付ける）を新しい順に ${ISSUE_EVENTS_SHOWN} 件まで、events_more はまだあるか、questions は、その issue に関連付けた答えを待つ質問（waiting。文を下の参照（#<番号>・owner/repo#<番号>・URL）で関連付ける。list_questions と同じスキーマ。番号の順）、findings はその issue のレビューの指摘（list_findings の rounds と同じスキーマ）を新しい ${ISSUE_ROUNDS_SHOWN} 回まで回の古い順に、findings_more はそれより古い回があるか。${LINK_NOTE}変化は /api/events の home のイベントで配信する。`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_activity",
    description:
      "コンソールの内部用。会話では呼ばない。コンソールの「リポジトリ」の画面の、人格ごとの対応中と直近の記録（{personas}）。全リポジトリの人格（メインと担当。サポートは除く）を、オンラインかによらず 1 人 1 件で返す。1 件は {id, working, last}。working は対応中の issue と PR（{number, kind（issue・pull）}。番号の順。オフラインの人格は空）、last はその人格の直近の記録（{seq, at, text}。なければ null）で、オン・オフ、ひと眠り、日記の記録、連絡係のお知らせと、リポジトリの記録と全体の記録は飛ばす。変化は /api/events の home のイベントで配信する。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_issue_log",
    description: `コンソールの内部用。会話では呼ばない。番号を指定したイシュー 1 件を、list_working_issues の 1 件と同じスキーマで返す。対応中、キュー、Ready、要検討、外から、クローズした issue のどれでも返し、PR の番号も受け取る（kind が pull。記録と質問は PR 自身の番号で関連付ける）。list_working_issues と違うのは次のとおり。owner はオーナーがいないか分からなければ null（もういない人格は name が null）。working はオフラインの人格のものも返す。closed_at は GitHub のクローズした時刻（分からなければ、den がクローズしたと知った時刻）で、open なら null。pulls には、過去にクローズした PR も den.db に保存した分から入れる。diff は、マージされた PR ならどれにもあり、open な PR では対応中のものだけにある。events は新しい順に limit 件（1〜${ISSUE_EVENTS_MAX}、既定 ${ISSUE_EVENTS_SHOWN}）まで。before を付けると、その seq より古い記録を返す（追加読み込み。events_more が true なら、返った一番古い seq を付けて続きを取得する。記録のほかは同じものを返す）。キャッシュと den.db に保存した分から返し、呼ばれたときに GitHub からは取得しない。どちらにもない番号は not_found。変化は /api/events の home のイベントで配信する。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue か PR の番号" },
        before: { type: "integer", description: "この seq より古い記録を返す" },
        limit: { type: "integer", minimum: 1, maximum: ISSUE_EVENTS_MAX, description: `返す記録の件数の上限（1〜${ISSUE_EVENTS_MAX}、既定 ${ISSUE_EVENTS_SHOWN}）` },
      },
      required: ["repo", "issue"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "flag_digest",
    description: `コンソールの内部用。会話では呼ばない。メッセージの要約にフラグを付ける・解除し、{message, flagged, flagged_at, rev} を返す（rev はフラグを変えた書き換えのリビジョン）。フラグだけで、内容は添えない。フラグを付けて ${FLAG_DELAY / 1000} 秒たつと、den が要約を作り直して差し替える（作り直す前の要約は残す）。それより前に解除すれば何もしない。要約を作っている間と、作り直せない要約（本文がない・本文の先頭や見出しにフォールバックした要約。記録の flaggable が false）に付けるのは conflict、ないメッセージは not_found。フラグの付いた要約は list_flagged_digests で取得する。`,
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "integer", minimum: 1, description: "メッセージの記録の seq" },
        flagged: { type: "boolean", description: "true でフラグを付け、false で解除する" },
      },
      required: ["message", "flagged"],
    },
  },
  {
    name: "accept_finding",
    description: `コンソールの内部用。会話では呼ばない。見送り（declined）のレビューの指摘を採用（accepted）に替え、{repo, repo_full, issue, finding, findings_rev, persona} を返す（issue は指摘のある issue、persona は知らせた人格の {id, name}）。den が連絡係になり、替えたことをその指摘の回を記録した人格（分からないか一覧にいなければ指摘のある issue のオーナー、それもいなければリポジトリのメイン）に配信する。人格は直しを担当に送る。理由は「見送りから採用に替えました。<人格> に知らせました」に置き換える。人格がオフラインならオンにしに行き（待たずに返す）、オンラインになったら配信する。見送りでない指摘と、知らせる人格がいない指摘と、回の PR が open でない（マージしたか閉じた）か、open か分からない指摘は conflict、ない指摘は not_found。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: REPO_ISSUE.repo,
        finding: { type: "string", description: "指摘の指し方。#<PR>-<記号>（#570-b）、PR のない回の指摘は #<issue>-<記号>" },
      },
      required: ["repo", "finding"],
    },
  },
  {
    name: "split_finding",
    description: `コンソールの内部用。会話では呼ばない。見送り（declined）のレビューの指摘を、分けた先（split_to）のないまま別 issue に（split）替え、accept_finding と同じ形で返す。知らせる人格と配信は accept_finding と同じ。人格は issue を立て、set_finding で分けた先を入れる。理由は分けた先が入るまで「見送りから別イシューに替えました。<人格> に知らせました」。PR の状態は問わない。見送りでない指摘と、知らせる人格がいない指摘は conflict、ない指摘は not_found。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: REPO_ISSUE.repo,
        finding: { type: "string", description: "指摘の指し方。#<PR>-<記号>（#570-b）、PR のない回の指摘は #<issue>-<記号>" },
      },
      required: ["repo", "finding"],
    },
  },
  {
    name: "list_questions",
    description: `コンソールの内部用。会話では呼ばない。人格から利用者への質問を、人格ごとに番号の順で返す（{personas: [{id, repo, questions}], questions_rev}）。質問のない人格は返さない。repo を付ければそのリポジトリの人格だけ。答え済み・取り下げも返す（記録の保持期間で消える）。waiting を true にすれば答えを待つものだけ（「通知」の画面）。ログに置く位置は asked_at（聞き直したときだけ動き、答え・取り下げでは状態だけ変わる）。questions_rev は取得する前の、返したリポジトリごとの質問のリビジョン（list_personas の daemon.questions_rev と同じ）。${QUESTION_SHAPE}`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名か owner/repo。省けばすべて" },
        waiting: { type: "boolean", description: "true なら答えを待つものだけ。省けば答え済み・取り下げも" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "answer_question",
    description:
      "コンソールの内部用。会話では呼ばない。利用者がコンソールから質問の選択肢を選んで答え、{repo, question, questions_rev} を返す。choice（選択肢の文か 1 始まりの番号）が要り、自由な文は受け取らない（選択肢のない質問は、チャットで答えてもらう）。答え済みにして、連絡係で質問した人格に答えを配信する（オフラインならオンにしに行き、オンラインになったら配信する）。承認は choice 1（承認）で答える。答え済み・取り下げは conflict、ない番号は not_found、choice がないか選択肢にない choice か text を渡したか、連絡に答えたら invalid。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        id: QUESTION_REF,
        choice: { type: ["string", "integer"], description: "選んだ選択肢の文か、1 始まりの番号" },
      },
      required: ["id", "choice"],
    },
  },
  {
    name: "dismiss_question",
    description:
      "コンソールの内部用。会話では呼ばない。利用者がコンソールから答えを待つ質問を取り下げ、{repo, question, questions_rev} を返す。理由は「利用者が取り下げた」。answer_question と同じく、連絡係で質問した人格に取り下げたことを配信する（オフラインならオンにせず、オンラインになったら配信する）。連絡（notice）の取り下げは片付けで、人格に配信しない。答え済み・取り下げは conflict、ない番号は not_found。連絡係を起動しない den（DEN_LIAISON=false）では、連絡のほかは unavailable。",
    inputSchema: { type: "object", properties: { id: QUESTION_REF }, required: ["id"] },
  },
  {
    name: "get_push",
    description:
      "コンソールの内部用。会話では呼ばない。ブラウザの通知（Web Push）の {public_key, kinds} を返す。public_key は VAPID の公開鍵（base64url。ブラウザが購読するときに使う）。kinds は購読の宛先 endpoint がオンにしている種類（question・approval・notice・account）の配列で、登録していないか endpoint を省けば null。endpoint が https の URL でなければ invalid。",
    inputSchema: { type: "object", properties: { endpoint: { type: "string", description: "購読の宛先の URL（PushSubscription の endpoint）" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_push",
    description:
      "コンソールの内部用。会話では呼ばない。ブラウザの通知の購読 subscription を登録するか、オンにする種類を kinds に置き換え、{kinds} を返す。人格が ask_question で質問・承認・連絡を新しく登録したら、その種類をオンにしている購読に、人格の名前と文の通知を送る（押すと「通知」の画面を開く）。den が Claude のサインインの期限をアカウント（account）の通知で知らせたときも送る（押すと「サインイン」の画面を開く）。subscription は PushSubscription.toJSON() の形（endpoint は https の URL）。形が違うか、kinds に知らない種類があれば invalid。",
    inputSchema: {
      type: "object",
      properties: {
        subscription: {
          type: "object",
          description: "PushSubscription.toJSON() の形",
          properties: { endpoint: { type: "string" }, keys: { type: "object", properties: { p256dh: { type: "string" }, auth: { type: "string" } }, required: ["p256dh", "auth"] } },
          required: ["endpoint", "keys"],
        },
        kinds: { type: "array", items: { type: "string", enum: ["question", "approval", "notice", "account"] }, description: "通知する種類" },
      },
      required: ["subscription", "kinds"],
    },
  },
  {
    name: "remove_push",
    description: "コンソールの内部用。会話では呼ばない。ブラウザの通知の購読を外し、{removed}（外したか）を返す。endpoint が https の URL でなければ invalid。",
    inputSchema: { type: "object", properties: { endpoint: { type: "string", description: "購読の宛先の URL" } }, required: ["endpoint"] },
  },
  {
    name: "list_signins",
    description:
      "コンソールの内部用。会話では呼ばない。設定の「アカウント」の画面に出す、den が見張る Claude のプロファイル（既定と、repos.json で使うプロファイルのうちディレクトリのあるもの）を {profiles: [{profile, repos, logged_in, expires_at, stage, account}]} で返す。profile はディレクトリ（~/.claude-xxx）、repos はそのプロファイルを使うリポジトリの数、logged_in はサインインしているか、expires_at はサインインの期限（エポックからのミリ秒）、stage は期限の段階（soon はもうすぐ切れる、expired は切れた。どちらでもなければ null）、account は使っている Claude のアカウント {email, org, team}（team は Team のプランか）。claude auth status を読めなかった値は null。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_signin",
    description:
      "コンソールの内部用。会話では呼ばない。「サインイン」の画面の、Claude のプロファイル profile のサインインし直しの様子を {profile, state, url, local_url, expires_at, error, stage, stage_expires_at} で返す。state は idle（始めていない）・starting（claude auth login を起動して承認の画面のアドレスを待つ）・waiting（承認とコードを待つ）・checking（コードを渡して済むのを待つ）・done（済んだ）・failed（失敗。error に理由）。url は承認の画面のアドレス（承認の後にコードを出す。なければ null）、local_url は承認の後に localhost へ戻る承認の画面のアドレス（den のアプリが使う。なければ null）、expires_at は済んだときの新しい期限（エポックからのミリ秒。分からなければ null）。stage は den が知らせているサインインの期限の段階（soon はもうすぐ切れる、expired は切れた。知らせていなければ null）、stage_expires_at はその期限。知らないプロファイルは not_found。",
    inputSchema: { type: "object", properties: { profile: { type: "string", description: "プロファイルのディレクトリ（~/.claude か ~/.claude-<名前>）" } }, required: ["profile"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "start_signin",
    description:
      "コンソールの内部用。会話では呼ばない。Claude のプロファイル profile にサインインし直すのを始め（claude auth login を走らせる）、get_signin と同じスキーマで返す。承認の画面のアドレスは待たずに返すので、get_signin で読む。もう走っていれば、起動し直さずにその様子を返す。済んだか失敗した後なら始め直す。知らないプロファイルは not_found。",
    inputSchema: { type: "object", properties: { profile: { type: "string", description: "プロファイルのディレクトリ" } }, required: ["profile"] },
  },
  {
    name: "send_signin_code",
    description:
      "コンソールの内部用。会話では呼ばない。承認の後に Claude の画面に出たコード code（<code>#<state> の形）を、profile の claude auth login に渡し、get_signin と同じスキーマで返す（state は checking）。コードの形でなければ invalid、承認を待っていなければ conflict、知らないプロファイルは not_found。",
    inputSchema: {
      type: "object",
      properties: { profile: { type: "string", description: "プロファイルのディレクトリ" }, code: { type: "string", description: "承認の後のコード（<code>#<state>）" } },
      required: ["profile", "code"],
    },
  },
  {
    name: "explain_command",
    description: `コンソールの内部用。会話では呼ばない。コンソールの詳細の「解説」。persona の人格（そのサブエージェントも）が打った Bash の記録 seq（ブロックされたものも）のコマンドの解説を、連絡係でサポート（🛟）に頼み、{persona, support} を返す（どちらも id、name）。den が連絡係になり、記録に残したコマンド（マスク済み）と打った人格をサポートのチャットに配信する。サポートがオフラインならオンにしに行き（待たずに返す）、オンラインになったら配信する。まだ配信していない（配信している途中も）同じ記録の依頼は重複させない。seq が 1 以上の整数でないか、記録のコマンドが ${EXPLAIN_COMMAND_MAX} 文字を超えるか、persona がサポート自身なら invalid。知らない persona と、記録がない・Bash のコマンドを持たない・persona の記録でない seq は not_found。サポートのいない den と、連絡係を起動しない den（DEN_LIAISON=false）では unavailable。`,
    inputSchema: {
      type: "object",
      properties: {
        persona: { type: "string", description: "コマンドを打った人格の id。owner/repo なら、そのメイン" },
        seq: { type: "integer", minimum: 1, description: "解説してほしい Bash の記録（ブロックされたものも）の seq" },
      },
      required: ["persona", "seq"],
    },
  },
  {
    name: "get_backup",
    description:
      "コンソールの内部用。会話では呼ばない。設定（~/.config/den/ の git）のリモートを {dir, remote, sync, account, visibility, push} で返す。dir は設定のローカルのディレクトリ（ホームの下なら ~/…）。remote は最初のリモート（{name, url, repo}。repo は GitHub の owner/repo で、GitHub でなければ null）で、なければ null。sync は GitHub に push するか（ON/OFF。set_backup_sync で替える。false の間はリモートを残したまま push しない。den を再起動しても残る。読み込めなければ null）。account は gh の今のアカウント（リモートに設定するリポジトリの名前（owner/repo）を示すのに使う。取得できなければ null）。visibility はリモートの GitHub のリポジトリの今の公開範囲（private か public。呼ぶたびに GitHub から取得する。gh がない、リモートが GitHub のリポジトリでない、取得に失敗したら null）。push は push のステータス {state, pushed_at, error, retry_at}（リモートを設定していなければ null）。state は no_commits（まだコミットがなく push するものがない）・pending（最後に push できず、error の理由で retry_at にリトライする）・unsent（push していないコミットがあり次の見回りで push する）・pushed（今のコミットまで push できている）・paused（sync が false で、push していないコミットがある。push の失敗があっても pending にしない。再開したら push する）。error と retry_at は pending のときだけ値がある。pushed_at は今のリモートに最後に push できた時刻（まだなければ null）。push のステータスは den を再起動しても残る（retry_at が過ぎていれば、次の見回りでリトライする）。今のコミットか push のステータスを読み込めなければ push は null。時刻はエポックからのミリ秒。設定のない den では unavailable。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "connect_backup",
    description:
      "コンソールの内部用。会話では呼ばない。設定のリモートを GitHub のリポジトリ repo（owner/repo）に設定し、push する設定なら（sync が true）すぐ push を試して {remote, created, visibility, replaced, sync, pushed, push_error} を返す（replaced はほかのリモートから付け替えたか）。sync が false なら push しない（set_backup_sync で再開したら push する）。リポジトリがなければ visibility（既定 private）で作成する（created が true）。repo の末尾の .git は取り除く。既存のリポジトリの公開範囲が visibility と違えば conflict。内容のあるリポジトリは、ローカルの設定がその続き（リモートの今のブランチがローカルの祖先。前に push していたリポジトリなど）ならリモートに設定し、祖先が別、ローカルにまだコミットがない、ローカルが detached HEAD なら conflict、確かめる間にリモートが動いたら github_failed。ほかのリモートがあれば、sync が false なら付け替え（失敗したら前のリモートを残す）、true なら conflict（リモートを替えられるのは push を一時停止しているときだけ）。同じリポジトリをリモートに設定していれば、リモートを設定し直さずに push だけ試す。gh がなければ unavailable。push できなくてもリモートは設定したままにし、push_error に理由を返す（den が 1 時間おいてリトライする）。まだコミットがなければ pushed は false で、次のコミット（1 日 1 回）の後に push する。gh の失敗は github_failed。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        visibility: { type: "string", enum: ["private", "public"], description: "なければ作成するときの公開範囲。既定は private" },
      },
      required: ["repo"],
    },
  },
  {
    name: "disconnect_backup",
    description: "コンソールの内部用。会話では呼ばない。設定のリモート（最初のリモート）を削除し、{removed}（削除したリモート。なければ null）を返す。GitHub のリポジトリは削除しない。削除した後は push しない。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "set_backup_sync",
    description:
      "コンソールの内部用。会話では呼ばない。設定を GitHub に push するのを、リモートを残したまま一時停止する（sync が false）・再開する（true）。{sync, changed, connected, pushed, push_error} を返す（changed は ON/OFF が変わったか、connected はリモートがあるか）。一時停止している間は 1 日 1 回のコミットの後も push しない。OFF から ON に変わったら同じリモートへすぐ push を試す（push できなければ push_error に理由を返し、den が 1 時間おいてリトライする。リモートを設定していないかコミットがなければ pushed は false）。もう ON なら push しない（リトライ待ちの時刻を飛ばさない）。ON/OFF は den を再起動しても残り、リモートを削除しても残る。",
    inputSchema: {
      type: "object",
      properties: { sync: { type: "boolean", description: "true で push する（再開）、false で一時停止する" } },
      required: ["sync"],
    },
  },
  {
    name: "list_filters",
    description:
      "コンソールの内部用。会話では呼ばない。標準フィルター（den に付いてくる rules/filter.md）をパースした結果を {entries, off, off_error} で返す。entries はフィルター定義の見出し（### と ####）ごとの {id, extends, heading, section, commands, negatives}。extends はオーバーライドの元の :id（### なら null）、heading は見出しのテキスト、section は ## のセクション、commands は [{command, output}]（output は記録のテキスト。なければ null）、negatives はマッチしない例 [{reason, commands: [{command}]}]。off は command.switch で OFF にした :id（書いた順）。off_error は command.switch を読み込めなかった理由（なければ null）。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_filter_off",
    description:
      "コンソールの内部用。会話では呼ばない。標準フィルター id（:id。先頭の : はなくてよい）を OFF（off が true）・ON にし、{id, off, off_ids} を返す。OFF なら command.switch のその :id の行を off の 1 行にし、ON なら削除する（ほかの行は残す）。den は command.switch を読み込み直すので、すぐ効く。標準フィルターにない id は not_found。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "標準フィルターの :id" },
        off: { type: "boolean", description: "true で OFF、false で ON" },
      },
      required: ["id", "off"],
    },
  },
  {
    name: "list_log_filter",
    description:
      "コンソールの内部用。会話では呼ばない。ログフィルター（ツールとスキルの記録を表示するか）の一覧を {tools, learned_at, learning} で返す。tools は、切り替えられない Bash と SendMessage の行の後に、ツールのレジストリの名前を見つけた順に並べたもの。1 行は {name, kind, server, default, choice, shown, example, toggleable}。name は log.switch に書く名前（ツールはツールの名前、MCP のツールは mcp__<サーバー>__<ツール>、スキルはスキルの名前）、kind は種類（tool・mcp・skill）、server は MCP のツールのサーバー（ほかは null）、default は den の既定（読み取りだけのツールは off、ほかは on）、choice は log.switch の選択（on・off。なければ null）、shown は今表示するか、example は記録のテキストの例、toggleable は切り替えられるか（Bash と SendMessage は false）。learning はまだ収集している（収集し終えていない）か。learned_at は、収集し終えていれば収集し終えた時刻、収集している間は収集し終える予定の時刻（ツールのレジストリのテーブルを作成してから 1 日。まだ作成していなければ null。エポックからのミリ秒）。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_log_filter",
    description:
      "コンソールの内部用。会話では呼ばない。ログフィルターの 1 つの名前 name を on（表示する）・off（表示しない）・default（既定に戻す）にし、{name, choice}（choice は残した選択。既定に戻したら null）を返す。on・off は log.switch のその名前の行を 1 行だけにし（その行の # から後ろは残す）、default はその名前の行を削除する。ほかの行とコメントは残す。書き換えは次の読み込みから効く。Bash と SendMessage、名前のパターンにマッチしないもの（英数字と _・.・:・- だけで 200 字まで）、ほかの choice は invalid。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "log.switch に書く名前（list_log_filter の name）" },
        choice: { type: "string", enum: ["on", "off", "default"], description: "on（表示する）・off（表示しない）・default（既定に戻す）" },
      },
      required: ["name", "choice"],
    },
  },
  {
    name: "get_custom_filter",
    description:
      "コンソールの内部用。会話では呼ばない。カスタムフィルターのフィルター定義（~/.config/den/filter.md）を {text, toml, build} で返す。text は内容（なければ null）、toml は filter.toml があるか。build はビルドの状態 {state, started_at, finished_at, failures, error}。state は idle（den を起動してから保存していない）・stale（起動してから保存しておらず、filter.md が filter.toml より新しいか、filter.toml がない。ビルドの途中で再起動したなど。保存し直せばビルドし直す）・building・ok（filter.toml を入れ替えた）・failed（前の filter.toml のまま）。failures は検証エラー [{line, lines, text}]（line はフィルター定義の行番号。分からなければ null。lines は続く行の数。text は理由）、error はビルドできなかった理由。時刻はエポックからのミリ秒。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "save_custom_filter",
    description:
      "コンソールの内部用。会話では呼ばない。カスタムフィルターのフィルター定義（filter.md）を text ですぐ書き、バックグラウンドで den filter build --user と同じ処理で filter.toml をビルドし直して、get_custom_filter と同じスキーマで返す（ビルドの終わりは待たない。build.state は building）。ビルドした filter.toml が den filter --check と同じ検証を通れば filter.toml を入れ替え、検証エラーがあれば前の filter.toml のまま残し、検証エラーを build.failures に置く。ビルドしている間と、filter.md がなく filter.toml だけあるときは conflict。",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "filter.md の内容" } },
      required: ["text"],
    },
  },
  {
    name: "get_meeting",
    description:
      "コンソールの内部用。会話では呼ばない。会議の設定と状態を {frequency, last_at, next_at, running, last_result, memory_capacity} で返す。memory_capacity はメモリの容量（共有のメモリの項目の数の上限。既定は 80）。frequency は頻度（manual・daily・weekly・monthly。既定は manual）。last_at は前に開いた日時（まだなければ null）。next_at は次の目安で、前に開いた日時から（まだ開いていなければ頻度を選んだ日時から）、daily は 1 日後、weekly は 7 日後、monthly は 1 か月後（manual なら null）。running は会議中なら {started_at}、でなければ null。last_result は前の会議の結果 {finished_at, added, restored, removed}（まだなければ null）。時刻はエポックからのミリ秒。会議のない den では unavailable。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_meeting_frequency",
    description:
      "コンソールの内部用。会話では呼ばない。会議の頻度を frequency にし、get_meeting と同じスキーマで返す。頻度が替わったら、その日時を頻度を選んだ日時にする（まだ開いていなければ、next_at はここから数える）。den を再起動しても残る。ほかの値は invalid。",
    inputSchema: {
      type: "object",
      properties: { frequency: { type: "string", enum: ["manual", "daily", "weekly", "monthly"], description: "manual（手動）・daily（毎日）・weekly（毎週）・monthly（毎月）" } },
      required: ["frequency"],
    },
  },
  {
    name: "step_memory_capacity",
    description:
      "コンソールの内部用。会話では呼ばない。メモリの容量（共有のメモリの項目の数の上限）を delta（1 か -1）だけ増やし・減らし、get_meeting と同じスキーマで返す。容量は 0 から 999 に収める。会議は容量を超えて共有の項目を足せない。den を再起動しても残る。1・-1 のほかは invalid。",
    inputSchema: {
      type: "object",
      properties: { delta: { type: "integer", enum: [1, -1], description: "増やすなら 1、減らすなら -1" } },
      required: ["delta"],
    },
  },
  {
    name: "open_meeting",
    description:
      "コンソールの内部用。会話では呼ばない。会議をすぐ開き、get_meeting と同じスキーマ（running が入る）で返す。前の会議から今までに動いていた人格（サポートを除く）を参加者にし、オフラインならオンにして（会議のときだけスロットを超えてよい）、連絡係で提出を頼む。議長の 🛟 サポートが案を集約し、参加者が一言ずつ返してからサポートが決めて、共有のメモリに昇格する。会議の始まりと終わりでホームのリビジョンを増やす。会議の間は自動のひと眠りを頼まない。会議中なら conflict。会議・連絡係（DEN_LIAISON=false）・サポートのない den では unavailable。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_shared_memory",
    description:
      "コンソールの内部用。会話では呼ばない。共有のメモリ（~/.config/den/memory/_shared/ の 1 項目 1 ファイル）を {items} で返す。1 項目は {name, title, description, type, created_at, updated_at, from, core, index_chars}。index_chars は MEMORY.md に並べる行の字数。name はファイル名から .md を除いたもの、title はタイトル（なければ name）、description は要点、type は種類（feedback・user。なければ null）、created_at と updated_at はエポックからのミリ秒、from は昇格した元の {repo, persona}（分からなければ null）、core はコアルールなら true。作成した時刻の新しい順。同梱ルール（den が ~/.config/den/memory/_den/ に置き、MEMORY.md に並べる。メモリの容量に数えない）は items に混ぜず、{bundled} に {name, title, description, index_chars} で同梱の順に返す。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_shared_memory",
    description:
      "コンソールの内部用。会話では呼ばない。共有のメモリの 1 項目を {name, title, description, type, text, bundled} で返す。text はフロントマター（frontmatter）を除いた本文。共有のメモリにない name は同梱ルール（list_shared_memory の bundled）を返し、bundled が true（type は null）。どちらにもない name は not_found。",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "項目の名前（list_shared_memory の name）" } },
      required: ["name"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "delete_shared_memory",
    description: "コンソールの内部用。会話では呼ばない。共有のメモリの 1 項目のファイルと、各リポジトリの MEMORY.md のその行を消し、{name, lines_removed}（消した行の数）を返す。ない name は not_found。",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "項目の名前（list_shared_memory の name）" } },
      required: ["name"],
    },
  },
  {
    name: "set_shared_memory_core",
    description:
      "コンソールの内部用。会話では呼ばない。共有のメモリの 1 項目にコアルールの印を付け（core が true）・外し、{name, core} を返す。印は項目のフロントマターの metadata に core: true で残す。コアルールの項目は、会議の議長が write_shared_memory・remove_memory で変えられず、直しの案（propose_core_rule）を利用者が承認したときだけ入れ替わる。ない name は not_found。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "項目の名前（list_shared_memory の name）" },
        core: { type: "boolean", description: "コアルールにするなら true、外すなら false" },
      },
      required: ["name", "core"],
    },
  },
  {
    name: "list_reports",
    description:
      "コンソールの内部用。会話では呼ばない。設定の reports/ の速報と日次のまとめと会議の記録を、新しい日から日ごとに {today, months, days, more} で返す。1 日は {day, daily, flashes, reporters, meetings}。daily は日次のまとめ {name, summary, concerns}（なければ null）、flashes は速報 [{name, start, end, concerns}] を範囲の早い順に、reporters はカスタムのレポーターの速報 [{name, reporter, at, concerns}] を時刻の早い順に、meetings は会議の記録 [{name, small, at, summary}]（small は小さな会議か、at は終えた時刻）を時刻の早い順に。summary は要約の 1 行目、concerns は「気にすべき点」の節の項目の数、start と end は速報が受け持った範囲の時刻（H:MM。日を閉じた速報の end は 24:00）、reporter はレポーターの名前、at は書いた時刻（H:MM）。材料に何も入れなかった速報（quiet）は返さず、日次のまとめも速報も会議の記録もない日は返さない（会議の記録だけの日も返す）。today は den の手元の今日（YYYY-MM-DD）、months は md のある月（YYYY-MM。新しい順）、more はもっと古い日があるか。month（YYYY-MM）でその月に、before（YYYY-MM-DD）でその日より前に絞る。limit は日の数（1〜100。既定 20）。",
    inputSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "絞り込む月（YYYY-MM）" },
        before: { type: "string", description: "この日より前の日だけ返す（YYYY-MM-DD。続きを読むときに、前に返した一番古い日）" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "返す日の数（既定 20）" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_report",
    description: "コンソールの内部用。会話では呼ばない。速報か日次のまとめか会議の記録の 1 本を {name, kind, day, text, small?} で返す。kind は flash・daily・reporter（カスタムのレポーターの速報）・meeting（会議の記録）、text はフロントマターを除いた md、small は会議の記録にだけ添える、小さな会議か。ない name は not_found、レポートのファイル名の形でなければ invalid。",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "ファイル名（list_reports の name）" } },
      required: ["name"],
    },
    annotations: { readOnlyHint: true },
  },
] as const;

/** ツールの説明の頭。コンソールとサポートが使うツール（`REPO_TOOLS`）に付ける。 */
const REPO_NOTE = "コンソールとサポートが使う。ほかの人格は会話では呼ばない。";

/** コンソールとサポートが使う、リポジトリのツール。MCP のエンドポイントと HTTP サーバーの `/api/` の両方に出す。 */
const REPO_TOOLS = [
  {
    name: "list_repos",
    description:
      `${REPO_NOTE}den の repos.json のリポジトリの全エントリを {repos: [{name, repo, path, emoji, display_name, group, merge_branches, excluded_dirs, present, blocked}], groups, cloning} で返す。name は短縮名、repo は owner/repo、path は clone 先（ホームの下は ~ から始まるパス）、emoji と display_name は repos.json に書かれた値（空なら空。表示では 💻 と短縮名になる）、group は Claude のプロファイル（null は既定）、merge_branches は人格にマージを許すブランチ（空ならすべてのブランチ）、excluded_dirs は PR の変化量の対象外フォルダ（空なら test と tests）、present はローカルに clone 先（ディレクトリ）があるか。ローカルにないものも返す。blocked は、clone 先がないうえに clone もできない理由（clone 先にディレクトリでないものがある）で、なければ null。groups は edit_repo で選べるプロファイル（先頭の null は既定、続けて repos.json で使われているものとディレクトリがあるものを名前の順で）。cloning は add_repo か clone_repo で gh repo clone しているもの（[{name, repo, path}]）で、add_repo の分は終わるまで repos に載らない。`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_repo",
    description:
      `${REPO_NOTE}owner/repo とディレクトリを指定して repos.json に足し、{name, repo, path, cloned} を返す。ディレクトリがなければ gh repo clone する（cloned が true）。ディレクトリが clone なら origin が指定の owner/repo と同じときに足す（違えば conflict、GitHub の origin がなければ invalid）。clone でないディレクトリは invalid。短縮名（ディレクトリ名から決める）・clone 先・owner/repo がすでにあるエントリと重複すれば conflict。clone の失敗と、10 分でタイムアウトした clone は github_failed。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        dir: { type: "string", description: "clone 先のディレクトリ。絶対パスか ~ から始まるパス" },
      },
      required: ["repo", "dir"],
    },
  },
  {
    name: "preview_scan",
    description:
      `${REPO_NOTE}スキャンの下見。dir の下（それ自身を含め、3 階層まで。隠しディレクトリと node_modules には降りない）の clone を探し、repos.json には書かずに {candidates: [{name, repo, path}], conflicts: [{name, repo, path, existing}], skipped: [{path, reason}]} を返す。candidates は足せるもの、conflicts は短縮名か owner/repo がすでにあるエントリ（existing）と重複するもの、skipped は GitHub の origin がないなどで足せないもの。すでに載っている clone 先は返さない。dir がなければ not_found。`,
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "探すディレクトリ。絶対パスか ~ から始まるパス。既定は ~" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "edit_repo",
    description:
      `${REPO_NOTE}repos.json の短縮名 name のエントリの絵文字（emoji）・表示名（display_name）・プロファイル（group）を書き換え、list_repos の 1 件と同じスキーマで返す。付けたフィールドだけを変え、clone 先と短縮名は変えない。emoji と display_name は空にすると既定（💻 と短縮名）に戻る。ZWJ を含む絵文字も書き、表示では 💻 になる。変わるフィールドがなければ書かない。group は null（既定）か、repos.json で使われているプロファイルか、ディレクトリ（~/.claude-<名前>）があるプロファイルだけ（ほかは invalid）。ない短縮名は not_found。merge_branches はマージを許すブランチ（PR の向き先のブランチの名前。* は / を除く 0 字以上に合う。** を含む値は invalid）で、空ならすべてのブランチ。コンソールの /api/ からだけ変えられ、MCP からは invalid。excluded_dirs は PR の変化量の対象外フォルダ（リポジトリの直下からのパス。その下のファイルをすべて除く。* と .. を含む値は invalid）で、空なら途中に test か tests というフォルダがあるファイルを除く。1 つでも書くと、書いたフォルダだけを除く。テストのフォルダのほか、生成したファイルのように手で書いていない差分のフォルダを入れる。excluded_dirs は、サポートでない人格も list_repos で確かめて変えてよい。`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "リポジトリの短縮名" },
        emoji: { type: "string", description: "絵文字。空なら既定の 💻" },
        display_name: { type: "string", description: "表示名。空なら短縮名" },
        group: { type: ["string", "null"], description: "プロファイルの名前（~/.claude-<名前> の <名前>。ディレクトリではない）。null は既定" },
        merge_branches: { type: "array", items: { type: "string" }, description: "マージを許すブランチ。空ならすべてのブランチ。コンソールからだけ変えられる" },
        excluded_dirs: { type: "array", items: { type: "string" }, description: "対象外フォルダ。リポジトリの直下からのパス（例: spec）。空なら test と tests" },
      },
      required: ["name"],
    },
  },
  {
    name: "clone_repo",
    description:
      `${REPO_NOTE}repos.json に載っている短縮名 name のエントリの clone 先がなければ gh repo clone し、list_repos の 1 件と同じスキーマで返す。repos.json は書かない。ない短縮名は not_found、clone 先がもうあるか、同じものを足すか clone しているところなら conflict。clone の失敗と、10 分でタイムアウトした clone は github_failed。`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "リポジトリの短縮名" },
      },
      required: ["name"],
    },
  },
] as const;

type Tool = (typeof BOTH | typeof CONVERSATION_ONLY | typeof PANEL_ONLY | typeof REPO_TOOLS)[number];

/** ツールの名前。 */
export type ToolName = Tool["name"];

/** MCP のエンドポイントに出すツール（人格が会話で使うもの。リポジトリのツールはサポートが使う）。`tools/list` が返す。 */
export const MCP_TOOLS: readonly Tool[] = [...BOTH, ...CONVERSATION_ONLY, ...REPO_TOOLS];

/** コンソールが使うツール。HTTP サーバーの `/api/` に出す。 */
export const PANEL_TOOLS: readonly Tool[] = [...BOTH, ...PANEL_ONLY, ...REPO_TOOLS];

/** ツールを出すエンドポイント。エンドポイントごとに、呼べるツールを決める。 */
export type Door = "mcp" | "panel";

const DOOR_TOOLS: Record<Door, ReadonlySet<string>> = {
  mcp: new Set(MCP_TOOLS.map((tool) => tool.name)),
  panel: new Set(PANEL_TOOLS.map((tool) => tool.name)),
};

/** そのエンドポイントに出すツールの名前か。 */
export function offers(door: Door, name: string): name is ToolName {
  return DOOR_TOOLS[door].has(name);
}

/**
 * エンドポイント `door` からツールを呼び、結果のオブジェクトを返す。そのエンドポイントに出さないツールは呼ばない。
 * 失敗は `code` と `message` を持つ `DenError` で投げる（そのエンドポイントに出さないツールと知らないツールは `unknown_tool`、引数の誤りは `invalid`）。
 * den の処理の中の想定外の失敗は、そのまま投げる。
 */
export async function callTool(manager: Manager, door: Door, name: string, args: Args): Promise<Record<string, unknown>> {
  if (!offers(door, name)) throw new DenError("unknown_tool", `知らないツールです: ${name}`);
  // マージを許すブランチは、マージ権と同じくコンソールからだけ変える。人格が自分のマージの制限を外せないように
  if (door === "mcp" && name === "edit_repo" && args.merge_branches !== undefined) throw new DenError("invalid", "merge_branches はコンソールからだけ変えられます");
  return runTool(manager, name, args);
}

async function runTool(manager: Manager, name: ToolName, args: Args): Promise<Record<string, unknown>> {
  switch (name) {
    case "list_personas":
      return { daemon: await manager.daemon(), personas: await manager.personaDesk.list() };
    case "get_persona": {
      const query = {
        after: seqArg(args, "after"),
        before: seqArg(args, "before"),
        untilAt: seqArg(args, "until_at"),
        oldestFirst: flagArg(args, "oldest_first"),
        limit: limitArg(args, "limit"),
        atOrder: flagArg(args, "at_order"),
        sessionsLimit: limitArg(args, "sessions_limit", SESSIONS_MAX),
      };
      if (flagArg(args, "events_only")) return manager.eventDesk.eventsOf(text(args, "id"), query);
      // 記録と前のセッションの履歴は、絞り方か件数を付けたときだけ返す
      const events = EVENT_ARGS.some((key) => args[key] !== undefined && args[key] !== null);
      return manager.eventDesk.lookup(text(args, "id"), query, { events, sessions: query.sessionsLimit !== undefined });
    }
    case "turn_on":
      return manager.powerDesk.turnOn(text(args, "id"));
    case "turn_off":
      return manager.powerDesk.turnOff(text(args, "id"));
    case "retire":
      return manager.powerDesk.retire(text(args, "id"));
    case "split":
      // 公開側から文章を渡さない
      return manager.powerDesk.split(text(args, "repo"), text(args, "name"), "", splitFrom(args), groupArg(args.group));
    case "set_merge":
      return manager.mergeDesk.setMerge(text(args, "id"), args.mode, args.issues, { add: args.add_issue, remove: args.remove_issue });
    case "set_later":
      return manager.issueDesk.setLater(text(args, "repo"), args.issue, args.later);
    case "accept_issue":
      return manager.issueDesk.acceptIssue(text(args, "repo"), args.issue);
    case "request_review":
      return manager.issueDesk.requestReview(text(args, "repo"), args.issue);
    case "set_active":
      return manager.queueDesk.setActive(text(args, "id"), args.issue, args.active);
    case "set_all_green":
      return manager.queueDesk.setAllGreen(text(args, "id"), args.pr, args.all_green);
    case "queue_issue":
      return manager.queueDesk.queueIssue(text(args, "id"), args.issue, args.position);
    case "unqueue_issue":
      return manager.queueDesk.unqueueIssue(text(args, "id"), args.issue);
    case "advance_issue":
      return manager.queueDesk.advanceIssue(text(args, "repo"), args.issue, text(args, "persona"));
    case "stop_issue":
      return manager.queueDesk.stopIssue(text(args, "repo"), args.issue);
    case "emergency_stop":
      return manager.emergencyDesk.emergencyStop(text(args, "repo"));
    case "emergency_resume":
      return manager.emergencyDesk.emergencyResume(text(args, "repo"));
    case "ask_nap":
      return manager.napDesk.askNap(text(args, "id"));
    case "ask_nap_all":
      return manager.napDesk.askNapAll();
    case "set_model":
      // model のない呼び出しは invalid（既定に戻すのは null を渡したときだけ）
      return manager.powerDesk.setModel(text(args, "id"), args.model);
    case "get_issue":
      return manager.issueDesk.getIssue(text(args, "repo"), args.issue);
    case "list_work":
      return manager.issueDesk.work(text(args, "repo"));
    case "refresh_work":
      return manager.issueDesk.refreshWork(text(args, "repo"));
    case "list_closed_issues":
      return manager.issueDesk.closedIssues(text(args, "repo"), { before: cursorArg(args, "before", "before_number"), limit: limitArg(args, "limit", CLOSED_MAX) ?? CLOSED_PAGE_SHOWN });
    case "list_timeline":
      return manager.eventDesk.timeline(seqArg(args, "before"), limitArg(args, "limit", TIMELINE_MAX));
    case "list_repo_timeline":
      return manager.eventDesk.repoTimeline(text(args, "repo"), seqArg(args, "before"), limitArg(args, "limit", REPO_TIMELINE_MAX));
    case "list_working_issues":
      return manager.issueDesk.workingIssues();
    case "list_activity":
      return manager.eventDesk.activity();
    case "get_issue_log":
      return manager.issueDesk.issueLog(text(args, "repo"), args.issue, seqArg(args, "before"), limitArg(args, "limit", ISSUE_EVENTS_MAX));
    case "flag_digest":
      return manager.eventDesk.flagDigest(args.message, args.flagged);
    case "accept_finding":
      return manager.questionDesk.changeDeclined(text(args, "repo"), args.finding, "accepted");
    case "split_finding":
      return manager.questionDesk.changeDeclined(text(args, "repo"), args.finding, "split");
    case "list_flagged_digests":
      return manager.eventDesk.flaggedDigests();
    case "list_findings":
      return manager.questionDesk.listFindings(text(args, "repo"), args.issue, args.pr);
    case "record_findings":
      return { ...(await manager.questionDesk.recordFindings(text(args, "repo"), args.issue, args.round, args.pr, args.findings)), reply_note: FINDINGS_REPLY_NOTE };
    case "import_github_reviews":
      return { ...(await manager.questionDesk.importGithubReviews(text(args, "repo"), args.issue, args.pr)), reply_note: FINDINGS_REPLY_NOTE };
    case "set_finding":
      return { ...(await manager.questionDesk.setFinding(text(args, "repo"), args.finding, args.state, args.reason, args.split_to)), reply_note: FINDINGS_REPLY_NOTE };
    case "ask_question":
      return manager.questionDesk.askQuestion(text(args, "id"), args.text, args.choices, args.question, args.recommend, args.kind);
    case "list_my_questions":
      return manager.questionDesk.listMyQuestions(text(args, "id"));
    case "list_merge_rights":
      return manager.mergeDesk.listMergeRights(text(args, "id"));
    case "list_issues":
      return manager.issueDesk.listIssues(text(args, "id"), optionalText(args, "repo"), issueFilterArg(args));
    case "record_answer":
      return manager.questionDesk.recordAnswer(text(args, "id"), args.question, args.choice, args.text);
    case "withdraw_question":
      return manager.questionDesk.withdrawQuestion(text(args, "id"), args.question, args.reason);
    case "record_slip":
      return manager.questionDesk.recordSlip(text(args, "id"), args.text);
    case "save_diary": {
      // 呼んだセッションで確かめる（POST /oyasumi と同じ）。人格のセッションでなければ not_found、id の人格の今のセッションでなければロックの中で conflict
      const session = text(args, "session");
      if (!session) throw new DenError("invalid", "session がありません");
      if (args.split !== undefined && args.split !== null && typeof args.split !== "string") throw new DenError("invalid", "split は文字列です");
      const id = text(args, "id");
      const diary = text(args, "text");
      await manager.transcriptDesk.personaOfSession(session);
      return manager.napDesk.diary(id, diary, (args.split as string | null | undefined) ?? undefined, session);
    }
    case "list_questions":
      return manager.questionDesk.listQuestions(args.repo, args.waiting);
    case "answer_question":
      // コンソールから自由な文は受け取らない（「公開の原則」）。選択肢のない質問は、チャットで答えてもらう
      if (args.text !== undefined) throw new DenError("invalid", "answer_question は自由な文（text）を受け取りません。choice で選択肢を選んでください");
      return manager.questionDesk.answerQuestion(args.id, args.choice);
    case "dismiss_question":
      return manager.questionDesk.dismissQuestion(args.id);
    case "explain_command":
      return manager.questionDesk.explainCommand(text(args, "persona"), args.seq);
    case "get_push":
      return manager.questionDesk.getPush(args.endpoint);
    case "set_push":
      return manager.questionDesk.setPush(args.subscription, args.kinds);
    case "remove_push":
      return manager.questionDesk.removePush(args.endpoint);
    case "list_signins":
      return manager.signinDesk.listSignins();
    case "get_signin":
      return manager.signinDesk.getSignin(args.profile);
    case "start_signin":
      return manager.signinDesk.startSignin(args.profile);
    case "send_signin_code":
      return manager.signinDesk.sendSigninCode(args.profile, args.code);
    case "list_repos":
      return manager.repoDesk.list();
    case "add_repo":
      return manager.repoDesk.add(text(args, "repo"), text(args, "dir"));
    case "preview_scan":
      return manager.repoDesk.previewScan(args.dir === undefined || args.dir === null ? "~" : text(args, "dir"));
    case "edit_repo":
      return manager.repoDesk.edit(text(args, "name"), { emoji: args.emoji, display_name: args.display_name, group: args.group, merge_branches: args.merge_branches, excluded_dirs: args.excluded_dirs });
    case "clone_repo":
      return manager.repoDesk.clone(text(args, "name"));
    case "get_backup":
      return manager.canonDesk.canonRemote();
    case "connect_backup":
      return manager.canonDesk.connectCanon(text(args, "repo"), args.visibility);
    case "disconnect_backup":
      return manager.canonDesk.disconnectCanon();
    case "set_backup_sync":
      return manager.canonDesk.setCanonSync(args.sync);
    case "list_filters":
      return manager.filterDesk.list();
    case "set_filter_off":
      return manager.filterDesk.setOff(args.id, args.off);
    case "list_log_filter":
      return manager.logFilterDesk.list();
    case "set_log_filter":
      return manager.logFilterDesk.set(args.name, args.choice);
    case "get_custom_filter":
      return manager.filterDesk.custom();
    case "save_custom_filter":
      return manager.filterDesk.save(args.text);
    case "get_meeting":
      return manager.meetingDesk.requireMeeting().get();
    case "set_meeting_frequency":
      return manager.meetingDesk.requireMeeting().setFrequency(args.frequency);
    case "open_meeting":
      return manager.meetingDesk.openMeeting();
    case "open_small_meeting":
      return manager.meetingDesk.openSmallMeeting(text(args, "id"), args.participants, args.item, args.topic);
    case "finish_meeting":
      return manager.meetingDesk.finishMeeting(text(args, "id"), args.added, args.restored, args.removed, args.report);
    case "remove_memory":
      return manager.meetingDesk.removeMemory(text(args, "id"), args.path, args.moved);
    case "write_shared_memory":
      return manager.meetingDesk.writeSharedMemory(text(args, "id"), args);
    case "propose_core_rule":
      return manager.meetingDesk.proposeCoreRule(text(args, "id"), args);
    case "step_memory_capacity":
      return manager.meetingDesk.requireMeeting().stepCapacity(args.delta);
    case "list_shared_memory":
      return manager.meetingDesk.requireShared().list();
    case "get_shared_memory":
      return manager.meetingDesk.requireShared().get(args.name);
    case "delete_shared_memory":
      return manager.meetingDesk.deleteSharedMemory(args.name);
    case "set_shared_memory_core":
      return manager.meetingDesk.setSharedMemoryCore(args.name, args.core);
    case "list_reports":
      return manager.meetingDesk.listReports({ month: args.month, before: args.before, limit: args.limit });
    case "get_report":
      return manager.meetingDesk.requireReports().get(args.name);
  }
}

function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new DenError("invalid", `${key} は文字列です`);
  return value;
}

/** 任意の文字列の引数。なければ（null も）undefined。 */
function optionalText(args: Args, key: string): string | undefined {
  return args[key] === undefined || args[key] === null ? undefined : text(args, key);
}

/** `list_issues` の絞り込み（`state`・`owner`・`issues`）。なければ（null も）その条件で絞らない。 */
function issueFilterArg(args: Args): IssueFilter {
  const filter: IssueFilter = {};
  const state = args.state;
  if (state !== undefined && state !== null) {
    if (state !== "ready" && state !== "later" && state !== "external") throw new DenError("invalid", "state は ready・later・external のどれかです");
    filter.state = state;
  }
  const owner = optionalText(args, "owner");
  if (owner !== undefined) filter.owner = owner;
  const issues = args.issues;
  if (issues !== undefined && issues !== null) {
    if (!Array.isArray(issues) || !issues.every((n) => Number.isSafeInteger(n) && (n as number) >= 1)) throw new DenError("invalid", "issues は 1 以上の整数の配列です");
    filter.issues = issues as number[];
  }
  return filter;
}

/** 任意の整数の引数（記録の `seq`）。なければ（null も）undefined。 */
function seqArg(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value)) throw new DenError("invalid", `${key} は整数です`);
  return value as number;
}

/** `get_persona` の引数のうち、付けると記録を返すもの。 */
const EVENT_ARGS = ["limit", "after", "before", "until_at", "oldest_first", "at_order", "events_only"];

/** `get_persona` の `limit`・`sessions_limit`。なければ（null も）undefined。1〜`max` の整数でなければ `invalid`。 */
function limitArg(args: Args, key: string, max = EVENTS_SHOWN): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw new DenError("invalid", `${key} は 1 から ${max} の整数です`);
  }
  return value as number;
}

/** 閉じたものの並びの位置。時刻の引数 `atKey` がなければ null。番号の引数 `numberKey` は時刻と一緒にだけ使える。 */
function cursorArg(args: Args, atKey: string, numberKey: string): ClosedQuery["before"] {
  const at = seqArg(args, atKey);
  const number = seqArg(args, numberKey);
  if (number !== undefined && at === undefined) throw new DenError("invalid", `${numberKey} は ${atKey} と一緒に使います`);
  // 番号がなければ、その時刻より前に閉じたものだけ（同じ時刻のものは含めない）
  return at === undefined ? null : { at, number: number ?? 0 };
}

/** 任意の真偽値の引数。なければ（null も）undefined。真偽値でなければ `invalid`。 */
function flagArg(args: Args, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new DenError("invalid", `${key} は true か false です`);
  return value;
}
