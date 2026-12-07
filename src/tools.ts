import type { Args } from "./body.ts";
import { DenError } from "./errors.ts";
import {
  CLOSED_ISSUES_SHOWN,
  CLOSED_MAX,
  CLOSED_SHOWN,
  type ClosedQuery,
  EVENTS_SHOWN,
  EXPLAIN_COMMAND_MAX,
  ISSUE_EVENTS_SHOWN,
  ISSUE_ROUNDS_SHOWN,
  type Manager,
  MODELS,
  SESSIONS_MAX,
  SESSIONS_SHOWN,
  SLIP_TEXT_MAX,
  SPLIT_DIARY_WAIT,
  splitFrom,
  TIMELINE_MAX,
  TIMELINE_SHOWN,
} from "./manager.ts";
import { FINDING_SOURCES, FINDING_STATES, FINDINGS_MAX, SUMMARY_MAX, TEXT_MAX } from "./findings.ts";
import { FLAG_DELAY, FLAGGED_SHOWN } from "./messages.ts";
import { CHOICE_MAX, CHOICES_MAX, QUESTION_KINDS, QUESTION_TEXT_MAX } from "./questions.ts";
import { groupArg } from "./profile.ts";

const ID = { id: { type: "string", description: "人格の id" } };
/** `list_work` の `closed_limit` の既定。 */
const CLOSED_PAGE_SHOWN = 10;
const ID_OR_REPO = { id: { type: "string", description: "人格の id。den の repos.json のリポジトリ（owner/repo）なら、そのメイン" } };
/** 「外から」の issue の扱い。`set_later`・`set_active` の説明に入れる。 */
const EXTERNAL_NOTE = "「外から」の issue は読まず、手を出さない。コンソールで受け入れると Ready になる。";
/** ほかのリポジトリに立てた issue の扱い。`set_active` の説明に入れる。 */
const OTHER_REPO_NOTE =
  "ほかのリポジトリに作成した issue は、そのリポジトリのメインがオーナーになる（コンソールからの検討の依頼もそのメインに送られる）。作成した人格は、オーナーと進め方をそのメインに任せる。";
/** issue を立てずに PR だけで作るときの扱い（#723）。`set_active`・`queue_issue` の説明に入れる。 */
const PULL_NOTE =
  "issue の代わりに、自分のリポジトリの open な PR の番号も渡せる（扱いは issue と同じで、結果の kind が pull。PR がマージされるか閉じるとキューから削除される）。issue を作成せずに作るときは、動かし始めた時点でドラフトの PR を作成し（gh pr create --draft）、その PR の番号で set_active(<自分の id>, <PR の番号>, true) で対応中にする（呼び忘れに備えて den もキューに入れることがあり、すでに入っていれば何も変わらない）。閉じた・マージした PR は conflict。den を動かしているアカウントと DEN_TRUSTED_ACCOUNTS 以外が作成した PR も conflict。";
/** レビューの指摘の扱い。指摘のツールの説明に入れる。 */
const FINDINGS_NOTE =
  "レビューの指摘はチャットに並べず、このツールで issue ごとに残す。チャットで利用者に相談するのは、仕様の向きに関わる指摘と特筆することだけ。利用者がチャットで言った指摘も記録する（出どころは user）。";
/**
 * 利用者への返事に書く範囲。`record_findings`・`set_finding` の結果の `reply_note` に添える。
 * 指示とツールの説明にもあるが、返事を書くときには目に入らず守られないことが多いので、結果にも置く（#1040）。
 */
export const FINDINGS_REPLY_NOTE = "利用者への返事には、修正する件数と見送る件数、仕様の向きに関わる指摘、特筆することだけを書く。指摘を 1 件ずつ並べない。";
/** 指摘の状態。指摘のツールの説明に入れる。 */
const FINDING_STATES_NOTE =
  "状態は open（未定）・accepted（採用）・declined（見送り。理由の reason が要る）・fixed（修正した）・split（別 issue に。分けた先の split_to が要る）。fixed は、修正した PR を読み直して修正されていることを確かめてから付ける。";
/** 指摘の 1 件の形。指摘のツールの説明に入れる。 */
const FINDING_SHAPE =
  "指摘は {label, ref, round, source, source_name, summary, scene, state, reason, split_to, at, updated_at}。label はレビューした PR ごとに a, b, c … と続けて振る記号（回をまたいでも続け、z の次は aa。PR のない回は issue ごと）、ref は #<PR>-<label>（#570-a。PR のない回は #<issue>-<label>）のパターンの指し方で、set_finding の finding に渡す。round は何回目のレビューか。";
/** ロックの中の操作（`turn_on`・`turn_off`・`split`）の戻り値。そのツールの説明に入れる。 */
const STATUS_NOTE =
  "返すのは処理の後の人格の状態（list_personas の 1 行に context_usage と compactions を足したもの）。記録（events）と前のセッションの履歴（sessions）は返さないので、要るときは get_persona で取得する。";
/** 質問の扱い。質問のツールの説明に入れる。 */
const QUESTIONS_NOTE =
  "利用者への質問・承認・連絡は ask_question で den に登録し、kind で種類（question・approval・notice）を選ぶ（宛先は利用者だけ）。質問（question）は、返事がないと手を止めるものを登録し、コンソールかチャットで答えてもらう。その場で返事が来る質問は登録せず、返事が来ないまま話がほかへ移ったら登録する。承認（approval）は、利用者の承認を待って進める件で、答えは「承認」の 1 つだけ。チャットで話している最中でも必ず登録し、チャットで承認をもらったら record_answer に choice 1（承認）を付けて答え済みにし、断られたら withdraw_question で理由を添えて取り下げ、その件は進めない。コンソールで質問か承認を取り下げられたら、チャットで答えをもらっていればそれに従い、もらっていなければその件は進めず、利用者から話があるまで待つ。連絡（notice）は、利用者に必ず見てほしいこと（手を止めた理由、利用者の作業が要ることなど）で、答えるものはない。利用者が片付けるまで残り、片付けたことは届かない。返事待ちは答えを待つ質問と承認で決まる（連絡は含めない）。聞く前に list_my_questions で答えを待つ自分の質問を見て、同じことを聞き直すときは question に番号を付けて文と選択肢（勧める案を残すなら recommend も）を更新する。初めて聞くときだけ、チャットにも番号付きで書く（「#q2: …」と選択肢）。チャットで聞いた質問は、答えがないまま次の返事を書くときに ask_question で登録し、その返事からはチャットに書かない（文を変えて聞き直すときも同じ）。コンソールで答えると、連絡係がお知らせで答えを伝え、答え済みになる。";
/** 質問の 1 件の形。質問のツールの説明に入れる。 */
const QUESTION_SHAPE =
  "質問は {id, persona, kind, text, choices, recommend, state, answer, reason, created_at, asked_at, updated_at, answered_at}。id は #q<番号>（#q12）のパターンで、den 全体の連番。kind は question（質問）・approval（承認。choices は [\"承認\"]）・notice（連絡。choices は空で、答えられない）。recommend は勧める選択肢の 1 始まりの番号（なければ null）。state は waiting（答えを待つ）・answered（答え済み）・withdrawn（取り下げ）。answer は答え済みのとき {choice（選んだ選択肢の文。なければ null）, text（自由な文。なければ null）}、ほかは null。reason は取り下げの理由。asked_at は登録か、最後に文・選択肢を聞き直した時刻（答え・取り下げでは変わらない）、updated_at は最後に変わった時刻（聞き直し・答え・取り下げ）。時刻はミリ秒。";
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
      "全人格の一覧とデーモンの状態を返す。awaiting_reply が true の人格は、答えを待つ質問か承認（ask_question。連絡は含めない）がある（needs は一番新しい質問か承認の「#q<番号>: <文>」、なければ null）。address は今のセッションにメッセージを送るアドレス（uds:<パス> か bridge:session_…）で、オフラインなら null。group が自分と違う人格には名前では送れないので、送る直前に取得した address が uds: で始まるときだけ、それを SendMessage の宛先にする（bridge: か null なら送らない。オンにし直す・ひと眠りで替わるので使い回さない）。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_persona",
    description:
      `1 人格の詳細（list_personas の 1 行（address を含む）に、コンテキストの使用量、圧縮回数、最近の記録を足したもの）を返す。記録は、その人格の記録に、そのリポジトリの記録（scope が repo）を統合したもの。全体の記録（scope が den）は、人格どうしのメッセージを除いて含まない。人格どうしのメッセージは、本文（body・summary・msg_hash）のある全体の記録（kind が talk。送り主と宛先の from_persona・to_persona、den の外なら名前の from_name・to_name）を 1 通 1 件にし、送り主か宛先がその人格のものだけを統合する。要約ができていれば digest（要約）・act（送った側がしていること）・flagged_at（要約のフラグ）・flaggable（フラグを付けられるか）がある。送った・受けた・届かず・断られたは、その人格の配信の記録（direction があり、本文はない）で、message にメッセージの記録の seq がある。新しい順に limit 件（1〜${EVENTS_SHOWN}、既定 ${EVENTS_SHOWN}）まで。seq は den 全体の連番で、人格ごとに見ると飛ぶ。after を付けるとその seq より新しいものだけ、before を付けるとより古いものを返す。until_at を付けると at がその時刻以前のものだけを返す。oldest_first が true なら古い順に limit 件まで返す（after の直後から）。at_order が true なら at の新しい順（同じ at なら seq の大きい順）に返す（oldest_first とは一緒に使えない）。events_more は、絞り込んだ結果が返した分の古い側（oldest_first なら新しい側）にまだ続くか。events_range は統合した記録の一番古い seq と一番新しい seq。events_only が true なら、id と記録のフィールド（events、events_more、events_range、versions）だけを返す。sessions は前のセッションの履歴（session_id、url（bridge のセッション。なければ null）、started_at（分からなければ null）、ended_at）で、ひと眠りでセッションが替わるたびに 1 件増え、90 日で消える。新しい順に sessions_limit 件（1〜${SESSIONS_MAX}、既定 ${SESSIONS_SHOWN}）まで返す。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        after: { type: "integer", description: "この seq より新しい記録だけを返す" },
        before: { type: "integer", description: "この seq より古い記録を返す" },
        until_at: { type: "integer", description: "at がこの時刻（ミリ秒）以前の記録だけを返す" },
        oldest_first: { type: "boolean", description: "true なら古い順に返す（after の直後から）" },
        limit: { type: "integer", minimum: 1, maximum: EVENTS_SHOWN, description: `返す記録の件数の上限（1〜${EVENTS_SHOWN}、既定 ${EVENTS_SHOWN}）` },
        at_order: { type: "boolean", description: "true なら、at の新しい順（同じ at なら seq の大きい順）に返す。oldest_first とは一緒に使えない" },
        events_only: { type: "boolean", description: "true なら、id と記録のフィールドだけを返す（コンテキストの使用量などを作らない）" },
        sessions_limit: {
          type: "integer",
          minimum: 1,
          maximum: SESSIONS_MAX,
          description: `返す前のセッションの履歴の件数の上限（1〜${SESSIONS_MAX}、既定 ${SESSIONS_SHOWN}）`,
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
      `グループを選ぶと、そのプロファイル（Claude のアカウント）で動かす（引き継ぎ元のグループは問わない）。` +
      `名前が空・長すぎる・使えない文字は invalid、もういる名前（日記を待っている名前も）は conflict、スロットが一杯なら slots_full。` +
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
          description: "グループ。省略時はリポジトリの既定。空文字は既定のプロファイル（daemon.groups の null）。選べるのは list_personas の daemon.groups",
        },
      },
      required: ["repo", "name"],
    },
  },
  {
    name: "set_later",
    description:
      `issue の「要検討」を付ける・解除し、{repo, repo_full, issue, later, work_rev} を返す。「要検討」は、利用者と決めることが残っている issue。人格が作成した issue は最初から Ready。利用者に「要検討」と言われたときに later: true で付ける。利用者が Ready にすると言ったら later: false で解除する。自分の判断では解除しない。「要検討」はアサインするかの目安で、「要検討」の issue はコンソールのイシューのタブで一覧の下にグループ化され、コンソールから検討を頼まれる。「要検討」にすると、その issue はキューから削除される。den の中だけに保存し、GitHub のラベルとアサインは変えない。den を再起動しても、issue が閉じても残る。付けられるのは open な issue だけ（閉じた issue は conflict、PR の番号やない番号は invalid）。${EXTERNAL_NOTE}「外から」の issue には、付けるのも解除するのも conflict。`,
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
    description: `issue のレビューの指摘を回ごとにグループ化して返す（{repo, repo_full, issue, rounds: [{round, pr, at, findings}], findings_rev}）。回は古い順、回の中は記号の順。pr はその回でレビューした PR の番号（なければ null）、at はその回を記録した時刻（ミリ秒）。pr を付けると、その PR の回だけを返す。findings_rev は取得する前のリポジトリの指摘のリビジョン（list_personas の daemon.findings_rev と同じ）。${FINDING_SHAPE}${FINDING_STATES_NOTE}${FINDINGS_NOTE}`,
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
      `自分がオーナーの issue を対応中にする（対応中を解除する）。{repo, repo_full, issue, kind, owner, position, working, work_rev} を返す。kind は issue の番号が issue か PR か（issue・pull）。owner はオーナーの人格（id、name）、position はオーナーのキューの中の 1 始まりの位置、working は対応中にした人格（id、name、at）の配列（0 か 1 件）。issue ごとにオーナーは 1 人格で、対応中にできるのはオーナーだけ。issue を動かし始めるとき（調べ始める、実装を始める、ほかのエージェントに任せて自分が連絡先（PR のレビューとマージまでを見る）になる）に set_active(<自分の id>, <issue>, true) で対応中にする。自分で書くときも、任せて受け持つときも対応中にする。オーナーのいない issue を対応中にすると、自分のキューの先頭に入り、自分がオーナーになる。ほかの人格がオーナーの issue を対応中にするのは conflict なので、queue_issue で移してもらってから対応中にする。対応中を解除する（false）と、オーナーとキューはそのまま。オーナーをやめるときは unqueue_issue、ほかの人格に移すときは queue_issue を使う。PR がマージされて issue が閉じるまでは対応中のままにする（閉じるとキューから削除される）。マージ権が要るかによらず対応中にする。id は自分の id（den のツールは呼んだセッションを知らない）。自分の id は list_personas で探す。session_id が自分のセッション（環境変数 CLAUDE_CODE_SESSION_ID）と同じ行か、自分の名前（display_name と role。メインは role が null）の行の id を使う。owner/repo を渡すと、そのリポジトリのメイン。issue は自分のリポジトリのもの。対応中にできるのは open な Ready の issue と open な PR だけ（閉じた issue と「要検討」の issue は conflict、ない番号は invalid、知らない id は not_found）。${PULL_NOTE}${EXTERNAL_NOTE}「外から」の issue を対応中にするのは conflict。${OTHER_REPO_NOTE}`,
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
    name: "queue_issue",
    description:
      `issue を id の人格のキュー（オーナーである issue の並び）に入れる・並べ替える・移し、set_active と同じスキーマで返す。position は 1 始まりの位置で、省けば末尾。ほかの人格がオーナーの issue なら、その人格のキューから削除して id の人格に移す。issue 単位のマージ権も新しいオーナーに移る。オーナーと順番は人格どうしで相談して決め、このツールで変更する。コンソールの「進める」でキューに入った issue も同じ。issue ごとにオーナーは 1 人格。id はキューに入れる人格（移すときは移す相手）の id で、owner/repo ならそのリポジトリのメイン。人格の id は list_personas で探す。issue はその人格のリポジトリのもの。入れられるのは open な Ready の issue と open な PR だけ（閉じた issue と「要検討」の issue は conflict、ない番号は invalid、知らない id は not_found）。${PULL_NOTE}${EXTERNAL_NOTE}「外から」の issue は conflict。`,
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
    name: "record_findings",
    description: `${FINDINGS_NOTE}1 回のレビューの指摘をまとめて記録し、{repo, repo_full, issue, round, pr, findings, findings_rev, reply_note} を返す（reply_note は利用者への返事に書く範囲）。指摘がなくても、findings を空の配列にして回を記録する。空の配列は新しい回のときだけで、前の回に足すときは invalid。round を省けば次の回（初めてなら 1）にする。前の回に足すときは、その回の番号を付ける。pr はその回でレビューした PR の番号で、1 つの回は 1 つの PR。新しい回なら、その回の PR として残す（省けば PR のない回）。前の回に足すときは省けばその回の PR のままで、付けるならその回の PR と同じ番号にする（違えば invalid）。同じリポジトリにクローズ対象の issue のない PR（クローズ対象の issue が別のリポジトリにだけある PR も）の指摘は、issue を PR の番号にして記録する。記号は PR ごとに a から振り、回をまたいでも続ける（PR のない回は issue ごと）。記録した指摘の状態は open で、set_finding で替える。${FINDING_STATES_NOTE}${FINDING_SHAPE}findings_rev はリポジトリの指摘のリビジョンで、記録するたびに増える。pr を付けた回は、マージの判定が見る。マージには、その PR のレビューが 1 回以上要る。レビューは、その PR を対象に code-review スキルを呼んだ（番号か URL を付ける）か、PR を作成した人格でもマージする人格でもない人格が pr を付けて記録した回。その PR の回に未定（open）の指摘が残っていれば、マージは止まる。PR が作成される前に付いたマージ権では、その PR のすべての回を合わせて、採用（accepted・fixed・split）が 1 件もなければ、マージは止まり、その PR を通すマージ権は外れる。`,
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
              source: { type: "string", enum: [...FINDING_SOURCES], description: "出どころ。skill はレビュースキル、persona は人格、user は利用者" },
              source_name: { type: "string", maxLength: TEXT_MAX, description: "出どころの名前（スキルの名前や人格の名前）。任意" },
              summary: { type: "string", maxLength: SUMMARY_MAX, description: "一行の要約" },
              scene: { type: "string", maxLength: TEXT_MAX, description: "起きる場面（どんな入力や状態で、どうなるか）。任意" },
            },
            required: ["source", "summary"],
          },
        },
      },
      required: ["repo", "issue", "findings"],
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
    description: `${QUESTIONS_NOTE}質問を登録し、{repo, question, questions_rev} を返す。question を付けると新しく登録せず、答えを待つ自分のその質問の文と選択肢を置き換えて聞き直す（答え済み・取り下げとほかの人格の質問は conflict、ない番号は not_found。kind は付ければ置き換え、省けば元の種類のまま）。新しく登録するとき、kind は省けば question。approval と notice には choices と recommend を付けない（付けると invalid）。choices は選択肢の文の配列（${CHOICES_MAX} 件まで、一行で重複しない）で、省けば自由な文で答えてもらう。勧める案があれば recommend にその選択肢の 1 始まりの番号を 1 つ付ける（コンソールのバッジで「おすすめ」と示す。選択肢のない質問に付けると invalid）。聞き直しでは付けた値に置き換え、省けば削除する。${QUESTION_SHAPE}id は自分の id（den のツールは呼んだセッションを知らない。list_personas で探す）。questions_rev はリポジトリの質問のリビジョンで、替えるたびに増える。`,
    inputSchema: {
      type: "object",
      properties: {
        ...ID_OR_REPO,
        text: { type: "string", maxLength: QUESTION_TEXT_MAX, description: "質問の文" },
        kind: { type: "string", enum: [...QUESTION_KINDS], description: "種類。question（質問）・approval（承認）・notice（連絡）。省けば question" },
        choices: { type: "array", maxItems: CHOICES_MAX, items: { type: "string", maxLength: CHOICE_MAX }, description: "選択肢の文の配列。省略可" },
        recommend: { type: "integer", minimum: 1, maximum: CHOICES_MAX, description: "勧める選択肢の 1 始まりの番号（1 つだけ）。省略可" },
        question: { ...QUESTION_REF, description: "聞き直す質問の番号（#q12）。省けば新しく登録する" },
      },
      required: ["id", "text"],
    },
  },
  {
    name: "list_my_questions",
    description: `答えを待つ自分の質問（waiting）を番号の順に返す（{id, questions, questions_rev}）。利用者に聞く前と、返事を書く前に毎回呼ぶ。同じことを聞いていれば ask_question に番号を付けて聞き直し、話の流れで答えが出たものは record_answer で答え済みに、要らなくなったものは withdraw_question で取り下げる。${QUESTION_SHAPE}`,
    inputSchema: { type: "object", properties: ID_OR_REPO, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "record_answer",
    description: `チャットで答えをもらったか、話の流れで答えが出た自分の質問を答え済みにし、ask_question と同じスキーマで返す。text に答えの要約を書き、選択肢を選んでもらったなら choice も付ける。承認は、チャットで承認をもらったときだけ choice に 1（承認）を付けて呼ぶ（choice のない承認は invalid）。断られた承認は呼ばずに withdraw_question で取り下げる。コンソールで答えた質問は連絡係が答え済みにするので呼ばない。答え済み・取り下げとほかの人格の質問は conflict、ない番号は not_found、連絡は invalid。`,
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
    description: `自分の失敗と頼まれていない操作を、短い文で自分の記録に残し、{id, seq, at, text} を返す（seq は記録の seq、text は残した文）。自分の操作の誤り（違うブランチに push した、消してはいけないファイルを消した、指示を読み違えて作り直したなど）や、頼まれていない操作（頼まれていない issue の作成・コミット・push・設定の変更など）に気づいたら、そのときに 1 件ずつ呼ぶ。利用者やほかの人格に指摘されて気づいたときも呼ぶ。記録はコンソールの記録に目立つ形で出る。text は何をしたかを 1 文で（${SLIP_TEXT_MAX} 文字まで。改行は空白にする。issue や PR は #<番号> で書く）。言い訳と直し方は書かず、直すのは別にする。id は自分の id（den のツールは呼んだセッションを知らない。list_personas で探す）。空の text は invalid、知らない id は not_found。`,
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
      "🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。利用者との相談から、共有のメモリの 1 項目を直す小さな会議を開き、get_meeting と同じスキーマ {frequency, last_at, next_at, running, last_result, memory_capacity} に、依頼を送った参加者の id（participants）を足して返す。participants は参加者の人格の id（項目の from_repo・from_persona と相談の中身から選ぶ。1 つ以上）、item は直す共有のメモリの項目の名前、topic は相談の中身。den がオフラインの参加者をオンにし（スロットを超えてよい）、連絡係で議題を伝える。提出は集めない。進め方はスキル den:meeting の「小さな会議」。finish_meeting で終える。定期の会議の前回に数えない（last_at・next_at・last_result を替えない）。id はサポートの id（_support。ほかは invalid）。空の participants・サポートを含む participants・空の topic は invalid、知らない参加者とない項目は not_found、会議中なら conflict。会議・連絡係・共有のメモリのない den では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        participants: { type: "array", items: { type: "string" }, minItems: 1, description: "参加者の人格の id" },
        item: { type: "string", description: "直す共有のメモリの項目の名前" },
        topic: { type: "string", description: "相談の中身（何をどう直したいか）" },
      },
      required: ["id", "participants", "item", "topic"],
    },
  },
  {
    name: "finish_meeting",
    description:
      "会議の議長の 🛟 サポートだけが呼ぶ（ほかの人格は呼ばない）。会議を終え、足した共有のメモリの数（added）・リポジトリのメモリに戻した数（restored）・削除した元のメモリの数（removed）を前の会議の結果に書いて（小さな会議では書かない）、get_meeting と同じスキーマ {frequency, last_at, next_at, running, last_result, memory_capacity} で返す。den が各リポジトリの MEMORY.md の共有のメモリの行をそろえ、会議のためにオンにした人格をオフに戻す。id はサポートの id（_support。ほかは invalid）。数は 0 以上の整数。会議中でなければ conflict。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "サポートの id（_support）" },
        added: { type: "integer", minimum: 0, description: "共有のメモリに足した項目の数" },
        restored: { type: "integer", minimum: 0, description: "共有から削除してリポジトリのメモリに戻した項目の数" },
        removed: { type: "integer", minimum: 0, description: "共有に残すと決めて削除した、元のメモリのファイルの数" },
      },
      required: ["id", "added", "restored", "removed"],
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
      "コンソールの内部用。会話では呼ばない。コンソールの「進める」。Ready の issue を persona の人格のキューの末尾に入れてオーナーにし、{repo, repo_full, issue, persona, position, work_rev} を返す。persona は入れた人格（id、name）、position はそのキューの中の位置。オフラインならオンにし、連絡係がお知らせで作業を依頼する。対応中の issue があっても割り込まない。入れられるのは open な Ready の issue で、オーナーのいないものだけ（「外から」「要検討」の issue と、オーナーのいる issue と、閉じた issue は conflict、PR の番号やない番号は invalid）。persona がリポジトリの人格でなければ invalid。連絡係を起動しない den（DEN_LIAISON=false）では unavailable。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
        persona: { type: "string", description: "キューに入れる人格の id。owner/repo なら、そのメイン" },
      },
      required: ["repo", "issue", "persona"],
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
      "コンソールの内部用。会話では呼ばない。issue を 1 件、GitHub から取得して {number, title, body, body_html, state, labels, author, created_at, updated_at, url} を返す。body は本文で、GitHub の Markdown のまま。body_html は GitHub がレンダリングした本文の HTML で、危ないものは GitHub が取り除いてある。非公開のリポジトリの添付画像は署名つきの URL（private-user-images.githubusercontent.com/...?jwt=...）で、作成されてから 5 分だけ使える。state は open か closed、labels はラベルの名前の配列、author は作成した人の GitHub のアカウント（取得できなければ null）、created_at と updated_at はエポックからのミリ秒（取得できなければ null）。「外から」「要検討」の issue と閉じた issue も返す。PR の番号やない番号は invalid、GitHub から取得できないか 10 秒でタイムアウトしたら github_failed。",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名（den の repos.json）か owner/repo" },
        issue: { type: "integer", minimum: 1, description: "issue の番号" },
      },
      required: ["repo", "issue"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_work",
    description:
      `コンソールの内部用。会話では呼ばない。den が 5 分ごとに GitHub から取得したキャッシュから、リポジトリの open な issue と PR と、閉じた PR（マージ済みと、マージせずに閉じたもの）を返す。issue の external は「外から」（人格以外が作成して、まだ受け入れていない issue と、受け入れた後に外からタイトルか本文を編集された issue）か、later は「要検討」（set_later）か、owner はオーナーの人格（id、name。なければ null）、position はそのキューの中の 1 始まりの位置（なければ null）、working は対応中にした人格（set_active。id、name、at）の配列（0 か 1 件）、author は作成した人の GitHub のアカウント（取得できなければ null）、created_by は作成した人格（id、name。人格が作成したと分からなければ null）、colleague はコラボレーター（den を動かしている GitHub のアカウント以外の人）が作成した issue の作者（login、avatar_url。プロフィール画像の URL で、取得できなければ null。人格・den を動かしているアカウントが作成した issue と、作者が分からない issue は null）。queues は人格の id ごとのキュー（オーナーである issue と PR の番号の配列）、queue_pulls はそのうち PR の番号（issue を作成せずに PR だけで作るもの。小さい順）。open な PR（pulls）にも owner・position・working が issue と同じスキーマである（キューに入れていなければ null・null・空）。open な PR の created_by は作成した人格（issue と同じスキーマ。人格が作成したと分からなければ null）。PR（pulls と closed_pulls）は、ドラフトの PR なら draft: true がある（ドラフトでなければない）。ベースブランチがデフォルトブランチ以外の PR には non_default_base（ベースブランチ）がある（ほかの PR にはない）。PR の base はベースブランチ（取得できなければない）。閉じた PR（closed_pulls）は閉じた時刻（closed_at）の新しい順で、closed_more はその先（古い側）にまだあるか。closed_limit も closed_before も付けなければ、閉じた PR は直近の ${CLOSED_SHOWN} 件までで、GitHub からは取得しない（キャッシュでそろわない分は、den が見回りのときに取得しておく）。closed_limit（1〜${CLOSED_MAX}）か closed_before を付けると、閉じた PR を closed_limit 件（既定 10）取得する。closed_before を付けると、closed_at がそれより前のもの（同じなら番号が closed_before_number より小さいもの）から取得する。位置を付けたときは、キャッシュで足りなければ GitHub から取得し、取得した分を少しの間キャッシュする。`,
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "リポジトリの短縮名" },
        closed_limit: { type: "integer", minimum: 1, maximum: CLOSED_MAX, description: `取得する閉じた PR の件数（1〜${CLOSED_MAX}、既定 10）` },
        closed_before: { type: "integer", description: "closed_at がこの時刻（ミリ秒）より前の閉じた PR から取得する" },
        closed_before_number: { type: "integer", description: "closed_before と一緒に使う。closed_at が closed_before と同じで番号がこれより小さいものも取得する（前に取得した一番古い PR の続き）" },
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
    name: "list_working_issues",
    description: `コンソールの内部用。会話では呼ばない。コンソールのホームの対応中の issue。全リポジトリの、オンラインの人格が対応中にした（set_active）issue を（オフラインの人格の対応中は返さない。対応中は外さない）、リポジトリの短縮名、番号の順に返し、その後ろに、オーナーのいた issue のうち最近クローズしたイシュー（全リポジトリで、クローズした時刻の新しい順に ${CLOSED_ISSUES_SHOWN} 件まで）を同じスキーマで足す（{issues}）。issue ごとに {repo, repo_full, issue, kind, title, url, owner, working, closed_at, state_reason, pull_state, draft, pulls, events, events_more, questions, findings, findings_more}。kind は issue か pull（issue を作成せずにキューに入れた PR。url は PR の URL、pulls は空、記録と質問は PR 自身の番号で関連付ける。クローズした PR も最近クローズしたイシューに出る）、pull_state は kind が pull のイシューの状態（対応中は open、クローズしたものは merged か closed。分からなければ null。kind が issue のイシューは null）、draft は対応中の kind が pull のイシューがドラフトの PR か（最近クローズしたイシューと kind が issue のイシューは false）。kind が pull のイシューのベースブランチがデフォルトブランチ以外なら non_default_base（ベースブランチ。キャッシュから。ほかにはない）。title はキャッシュのタイトル（なければ null）、owner はオーナーの人格（id、name。クローズした issue ではクローズしたときのオーナー）、working は対応中にした人格（id、name、at）の配列（クローズした issue では空）、closed_at はクローズした issue なら den がクローズしたと知った時刻（対応中なら null）、state_reason はクローズした issue の GitHub のクローズの理由（completed は完了、見送りと重複は not_planned。理由が分からないものと対応中は null）、pulls はその issue をクローズ対象の issue に含む PR（{number, state（open・merged・closed）, url}。ベースブランチがデフォルトブランチ以外の PR は、キャッシュから non_default_base も。den がキャッシュしている open な PR と直近にクローズした PR から。番号の順）、events は関連付けた記録（list_timeline と同じスキーマから repo と issues を除いたもの。オフラインの人格のものも。人格どうしのメッセージはメッセージの記録で 1 通 1 件。配信の記録の参照は、指すメッセージの記録のものとして関連付ける）を新しい順に ${ISSUE_EVENTS_SHOWN} 件まで、events_more はまだあるか、questions は、その issue に関連付けた答えを待つ質問（waiting。文を下の参照（#<番号>・owner/repo#<番号>・URL）で関連付ける。list_questions と同じスキーマ。番号の順）、findings はその issue のレビューの指摘（list_findings の rounds と同じスキーマ）を新しい ${ISSUE_ROUNDS_SHOWN} 回まで回の古い順に、findings_more はそれより古い回があるか。${LINK_NOTE}変化は /api/events の home のイベントで配信する。`,
    inputSchema: { type: "object", properties: {} },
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
    name: "list_questions",
    description: `コンソールの内部用。会話では呼ばない。人格から利用者への質問を、人格ごとに番号の順で返す（{personas: [{id, repo, questions}], questions_rev}）。質問のない人格は返さない。repo を付ければそのリポジトリの人格だけ。答え済み・取り下げも返す（記録の保持期間で消える）。waiting を true にすれば答えを待つものだけ（インボックス）。ログに置く位置は asked_at（聞き直したときだけ動き、答え・取り下げでは状態だけ変わる）。questions_rev は取得する前の、返したリポジトリごとの質問のリビジョン（list_personas の daemon.questions_rev と同じ）。${QUESTION_SHAPE}`,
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
      "コンソールの内部用。会話では呼ばない。ブラウザの通知（Web Push）の {public_key, kinds} を返す。public_key は VAPID の公開鍵（base64url。ブラウザが購読するときに使う）。kinds は購読の宛先 endpoint がオンにしている種類（question・approval・notice）の配列で、登録していないか endpoint を省けば null。endpoint が https の URL でなければ invalid。",
    inputSchema: { type: "object", properties: { endpoint: { type: "string", description: "購読の宛先の URL（PushSubscription の endpoint）" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_push",
    description:
      "コンソールの内部用。会話では呼ばない。ブラウザの通知の購読 subscription を登録するか、オンにする種類を kinds に置き換え、{kinds} を返す。人格が ask_question で質問・承認・連絡を新しく登録したら、その種類をオンにしている購読に、人格の名前と文の通知を送る（押すとインボックスを開く）。subscription は PushSubscription.toJSON() の形（endpoint は https の URL）。形が違うか、kinds に知らない種類があれば invalid。",
    inputSchema: {
      type: "object",
      properties: {
        subscription: {
          type: "object",
          description: "PushSubscription.toJSON() の形",
          properties: { endpoint: { type: "string" }, keys: { type: "object", properties: { p256dh: { type: "string" }, auth: { type: "string" } }, required: ["p256dh", "auth"] } },
          required: ["endpoint", "keys"],
        },
        kinds: { type: "array", items: { type: "string", enum: ["question", "approval", "notice"] }, description: "通知する種類" },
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
      "コンソールの内部用。会話では呼ばない。ログフィルター（ツールとスキルの記録を表示するか）の一覧を {tools, learned_at, learning} で返す。tools は、切り替えられない Bash と SendMessage の行の後に、ツールのレジストリの名前を見つけた順に並べたもの。1 行は {name, kind, server, default, choice, shown, example, toggleable}。name は log.switch に書く名前（ツールはツールの名前、MCP のツールは mcp__<サーバー>__<ツール>、スキルはスキルの名前）、kind は種類（tool・mcp・skill）、server は MCP のツールのサーバー（ほかは null）、default は den の既定（読み取りだけのツールは off、ほかは on）、choice は log.switch の選択（on・off。なければ null）、shown は今表示するか、example は記録のテキストの例、toggleable は切り替えられるか（Bash と SendMessage は false）。learning はまだ収集している（収集し終えていない）か。learned_at は、収集し終えていれば収集し終えた時刻、収集している間は収集し終える予定の時刻（ツールのレジストリのテーブルを作成してから 1 日。まだ作成していなければ null。エポックからのミリ秒）。ログフィルターのない den では unavailable。",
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
      "コンソールの内部用。会話では呼ばない。共有のメモリ（~/.config/den/memory/_shared/ の 1 項目 1 ファイル）を {items} で返す。1 項目は {name, title, description, type, created_at, updated_at, from, core, index_chars}。index_chars は MEMORY.md に並べる行の字数。name はファイル名から .md を除いたもの、title はタイトル（なければ name）、description は要点、type は種類（feedback・user。なければ null）、created_at と updated_at はエポックからのミリ秒、from は昇格した元の {repo, persona}（分からなければ null）、core はコアルールなら true。作成した時刻の新しい順。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_shared_memory",
    description: "コンソールの内部用。会話では呼ばない。共有のメモリの 1 項目を {name, title, description, type, text} で返す。text はフロントマター（frontmatter）を除いた本文。ない name は not_found。",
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
      "コンソールの内部用。会話では呼ばない。設定の reports/ の速報と日次のまとめを、新しい日から日ごとに {today, months, days, more} で返す。1 日は {day, daily, flashes, reporters}。daily は日次のまとめ {name, summary, concerns}（なければ null）、flashes は速報 [{name, start, end, concerns}] を範囲の早い順に、reporters はカスタムのレポーターの速報 [{name, reporter, at, concerns}] を時刻の早い順に。summary は要約の 1 行目、concerns は「気にすべき点」の節の項目の数、start と end は速報が受け持った範囲の時刻（H:MM。日を閉じた速報の end は 24:00）、reporter はレポーターの名前、at は書いた時刻（H:MM）。材料に何も入れなかった速報（quiet）は返さず、日次のまとめも速報もない日は返さない。today は den の手元の今日（YYYY-MM-DD）、months は md のある月（YYYY-MM。新しい順）、more はもっと古い日があるか。month（YYYY-MM）でその月に、before（YYYY-MM-DD）でその日より前に絞る。limit は日の数（1〜100。既定 20）。",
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
    description: "コンソールの内部用。会話では呼ばない。速報か日次のまとめの 1 本を {name, kind, day, text} で返す。kind は flash・daily・reporter（カスタムのレポーターの速報）、text はフロントマターを除いた md。ない name は not_found、レポートのファイル名の形でなければ invalid。",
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
      `${REPO_NOTE}den の repos.json のリポジトリの全エントリを {repos: [{name, repo, path, emoji, display_name, group, merge_branches, present, blocked}], groups, cloning} で返す。name は短縮名、repo は owner/repo、path は clone 先（ホームの下は ~ から始まるパス）、emoji と display_name は repos.json に書かれた値（空なら空。表示では 💻 と短縮名になる）、group はグループ（null は既定）、merge_branches は人格にマージを許すブランチ（空ならすべてのブランチ）、present はローカルに clone 先（ディレクトリ）があるか。ローカルにないものも返す。blocked は、clone 先がないうえに clone もできない理由（clone 先にディレクトリでないものがある）で、なければ null。groups は edit_repo で選べるグループ（先頭の null は既定、続けて repos.json で使われているグループとプロファイルのディレクトリがあるグループを名前の順で）。cloning は add_repo か clone_repo で gh repo clone しているもの（[{name, repo, path}]）で、add_repo の分は終わるまで repos に載らない。`,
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
      `${REPO_NOTE}repos.json の短縮名 name のエントリの絵文字（emoji）・表示名（display_name）・グループ（group）を書き換え、list_repos の 1 件と同じスキーマで返す。付けたフィールドだけを変え、clone 先と短縮名は変えない。emoji と display_name は空にすると既定（💻 と短縮名）に戻る。ZWJ を含む絵文字も書き、表示では 💻 になる。変わるフィールドがなければ書かない。group は null（既定）か、repos.json で使われているグループか、プロファイルのディレクトリ（~/.claude-<グループ>）があるグループだけ（ほかは invalid）。ない短縮名は not_found。merge_branches はマージを許すブランチ（PR の向き先のブランチの名前。* は / を除く 0 字以上に合う。** を含む値は invalid）で、空ならすべてのブランチ。コンソールの /api/ からだけ変えられ、MCP からは invalid。`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "リポジトリの短縮名" },
        emoji: { type: "string", description: "絵文字。空なら既定の 💻" },
        display_name: { type: "string", description: "表示名。空なら短縮名" },
        group: { type: ["string", "null"], description: "グループ。null は既定" },
        merge_branches: { type: "array", items: { type: "string" }, description: "マージを許すブランチ。空ならすべてのブランチ。コンソールからだけ変えられる" },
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
      return { daemon: await manager.daemon(), personas: await manager.list() };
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
      return flagArg(args, "events_only") ? manager.eventsOf(text(args, "id"), query) : manager.get(text(args, "id"), query);
    }
    case "turn_on":
      return manager.turnOn(text(args, "id"));
    case "turn_off":
      return manager.turnOff(text(args, "id"));
    case "retire":
      return manager.retire(text(args, "id"));
    case "split":
      // 公開側から文章を渡さない
      return manager.split(text(args, "repo"), text(args, "name"), "", splitFrom(args), groupArg(args.group));
    case "set_merge":
      return manager.setMerge(text(args, "id"), args.mode, args.issues, { add: args.add_issue, remove: args.remove_issue });
    case "set_later":
      return manager.setLater(text(args, "repo"), args.issue, args.later);
    case "accept_issue":
      return manager.acceptIssue(text(args, "repo"), args.issue);
    case "request_review":
      return manager.requestReview(text(args, "repo"), args.issue);
    case "set_active":
      return manager.setActive(text(args, "id"), args.issue, args.active);
    case "queue_issue":
      return manager.queueIssue(text(args, "id"), args.issue, args.position);
    case "unqueue_issue":
      return manager.unqueueIssue(text(args, "id"), args.issue);
    case "advance_issue":
      return manager.advanceIssue(text(args, "repo"), args.issue, text(args, "persona"));
    case "ask_nap":
      return manager.askNap(text(args, "id"));
    case "ask_nap_all":
      return manager.askNapAll();
    case "set_model":
      // model のない呼び出しは invalid（既定に戻すのは null を渡したときだけ）
      return manager.setModel(text(args, "id"), args.model);
    case "get_issue":
      return manager.getIssue(text(args, "repo"), args.issue);
    case "list_work":
      return manager.work(text(args, "repo"), closedArg(args));
    case "list_timeline":
      return manager.timeline(seqArg(args, "before"), limitArg(args, "limit", TIMELINE_MAX));
    case "list_working_issues":
      return manager.workingIssues();
    case "flag_digest":
      return manager.flagDigest(args.message, args.flagged);
    case "list_flagged_digests":
      return manager.flaggedDigests();
    case "list_findings":
      return manager.listFindings(text(args, "repo"), args.issue, args.pr);
    case "record_findings":
      return { ...(await manager.recordFindings(text(args, "repo"), args.issue, args.round, args.pr, args.findings)), reply_note: FINDINGS_REPLY_NOTE };
    case "set_finding":
      return { ...(await manager.setFinding(text(args, "repo"), args.finding, args.state, args.reason, args.split_to)), reply_note: FINDINGS_REPLY_NOTE };
    case "ask_question":
      return manager.askQuestion(text(args, "id"), args.text, args.choices, args.question, args.recommend, args.kind);
    case "list_my_questions":
      return manager.listMyQuestions(text(args, "id"));
    case "record_answer":
      return manager.recordAnswer(text(args, "id"), args.question, args.choice, args.text);
    case "withdraw_question":
      return manager.withdrawQuestion(text(args, "id"), args.question, args.reason);
    case "record_slip":
      return manager.recordSlip(text(args, "id"), args.text);
    case "save_diary": {
      // 呼んだセッションで確かめる（POST /oyasumi と同じ）。人格のセッションでなければ not_found、id の人格の今のセッションでなければロックの中で conflict
      const session = text(args, "session");
      if (!session) throw new DenError("invalid", "session がありません");
      if (args.split !== undefined && args.split !== null && typeof args.split !== "string") throw new DenError("invalid", "split は文字列です");
      const id = text(args, "id");
      const diary = text(args, "text");
      manager.personaOfSession(session);
      return manager.diary(id, diary, (args.split as string | null | undefined) ?? undefined, session);
    }
    case "list_questions":
      return manager.listQuestions(args.repo, args.waiting);
    case "answer_question":
      // コンソールから自由な文は受け取らない（「公開の原則」）。選択肢のない質問は、チャットで答えてもらう
      if (args.text !== undefined) throw new DenError("invalid", "answer_question は自由な文（text）を受け取りません。choice で選択肢を選んでください");
      return manager.answerQuestion(args.id, args.choice);
    case "dismiss_question":
      return manager.dismissQuestion(args.id);
    case "explain_command":
      return manager.explainCommand(text(args, "persona"), args.seq);
    case "get_push":
      return manager.getPush(args.endpoint);
    case "set_push":
      return manager.setPush(args.subscription, args.kinds);
    case "remove_push":
      return manager.removePush(args.endpoint);
    case "list_repos":
      return manager.listRepos();
    case "add_repo":
      return manager.addRepo(text(args, "repo"), text(args, "dir"));
    case "preview_scan":
      return manager.previewScan(args.dir === undefined || args.dir === null ? "~" : text(args, "dir"));
    case "edit_repo":
      return manager.editRepo(text(args, "name"), { emoji: args.emoji, display_name: args.display_name, group: args.group, merge_branches: args.merge_branches });
    case "clone_repo":
      return manager.cloneRepo(text(args, "name"));
    case "get_backup":
      return manager.canonRemote();
    case "connect_backup":
      return manager.connectCanon(text(args, "repo"), args.visibility);
    case "disconnect_backup":
      return manager.disconnectCanon();
    case "set_backup_sync":
      return manager.setCanonSync(args.sync);
    case "list_filters":
      return manager.listFilters();
    case "set_filter_off":
      return manager.setFilterOff(args.id, args.off);
    case "list_log_filter":
      return manager.listLogFilter();
    case "set_log_filter":
      return manager.setLogFilter(args.name, args.choice);
    case "get_custom_filter":
      return manager.customFilter();
    case "save_custom_filter":
      return manager.saveCustomFilter(args.text);
    case "get_meeting":
      return manager.getMeeting();
    case "set_meeting_frequency":
      return manager.setMeetingFrequency(args.frequency);
    case "open_meeting":
      return manager.openMeeting();
    case "open_small_meeting":
      return manager.openSmallMeeting(text(args, "id"), args.participants, args.item, args.topic);
    case "finish_meeting":
      return manager.finishMeeting(text(args, "id"), args.added, args.restored, args.removed);
    case "remove_memory":
      return manager.removeMemory(text(args, "id"), args.path, args.moved);
    case "write_shared_memory":
      return manager.writeSharedMemory(text(args, "id"), args);
    case "propose_core_rule":
      return manager.proposeCoreRule(text(args, "id"), args);
    case "step_memory_capacity":
      return manager.stepMemoryCapacity(args.delta);
    case "list_shared_memory":
      return manager.listSharedMemory();
    case "get_shared_memory":
      return manager.getSharedMemory(args.name);
    case "delete_shared_memory":
      return manager.deleteSharedMemory(args.name);
    case "set_shared_memory_core":
      return manager.setSharedMemoryCore(args.name, args.core);
    case "list_reports":
      return manager.listReports({ month: args.month, before: args.before, limit: args.limit });
    case "get_report":
      return manager.getReport(args.name);
  }
}

function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new DenError("invalid", `${key} は文字列です`);
  return value;
}

/** 任意の整数の引数（記録の `seq`）。なければ（null も）undefined。 */
function seqArg(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value)) throw new DenError("invalid", `${key} は整数です`);
  return value as number;
}

/** `get_persona` の `limit`・`sessions_limit`。なければ（null も）undefined。1〜`max` の整数でなければ `invalid`。 */
function limitArg(args: Args, key: string, max = EVENTS_SHOWN): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw new DenError("invalid", `${key} は 1 から ${max} の整数です`);
  }
  return value as number;
}

/** `list_work` の閉じた PR の読み方。`closed_limit` も `closed_before` もなければ undefined。 */
function closedArg(args: Args): ClosedQuery | undefined {
  const at = seqArg(args, "closed_before");
  const number = seqArg(args, "closed_before_number");
  const raw = args.closed_limit;
  if (raw !== undefined && raw !== null && (!Number.isSafeInteger(raw) || (raw as number) < 1 || (raw as number) > CLOSED_MAX)) {
    throw new DenError("invalid", `closed_limit は 1 から ${CLOSED_MAX} の整数です`);
  }
  const limit = raw === undefined || raw === null ? undefined : (raw as number);
  if (number !== undefined && at === undefined) throw new DenError("invalid", "closed_before_number は closed_before と一緒に使います");
  if (limit === undefined && at === undefined) return undefined;
  // 番号がなければ、その時刻より前に閉じたものだけ（同じ時刻のものは含めない）
  return { before: at === undefined ? null : { at, number: number ?? 0 }, limit: limit ?? CLOSED_PAGE_SHOWN };
}

/** 任意の真偽値の引数。なければ（null も）undefined。真偽値でなければ `invalid`。 */
function flagArg(args: Args, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new DenError("invalid", `${key} は true か false です`);
  return value;
}
