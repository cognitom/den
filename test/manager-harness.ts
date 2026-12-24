// manager のテスト（test/manager-*.test.ts）の下ごしらえ。偽の claude と gh、manager を作る関数、テストが読み書きする状態（`h`）と、ファイルをまたいで使う補助を持つ。
import { afterEach, beforeEach, expect } from "bun:test";
import { appendFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Analyzer } from "../src/transcript/analyze.ts";
import { Canon } from "../src/config/canon.ts";
import { Claude, type Exec } from "../src/claude/claude.ts";
import { DenError } from "../src/state/errors.ts";
import { Findings } from "../src/state/findings.ts";
import { ClosedIssues } from "../src/state/closed-issues.ts";
import { ClosedPulls } from "../src/state/closed-pulls.ts";
import type { PanelVersions } from "../src/desk/event-desk.ts";
import { Events, loadMarks } from "../src/state/events.ts";
import type { PullHead } from "../src/transcript/head.ts";
import type { Liaison } from "../src/config/liaison.ts";
import { FilterDesk } from "../src/desk/filter-desk.ts";
import { transcriptPath } from "../src/transcript/logs.ts";
import { Manager } from "../src/manager.ts";
import { Meeting } from "../src/config/meeting.ts";
import { Messages } from "../src/state/messages.ts";
import { NAP_TEXT } from "../src/state/notice-queue.ts";
import type { Processes } from "../src/claude/processes.ts";
import { Reporter } from "../src/report/report.ts";
import { ReportShelf } from "../src/report/report-shelf.ts";
import { Peers } from "../src/state/peers.ts";
import { type Repo, ReposFile } from "../src/config/repos.ts";
import type { State } from "../src/state/state.ts";
import { Store } from "../src/state/store.ts";
import { type GhExec, Work } from "../src/state/work.ts";
import { FakeGit } from "./fake-git.ts";
import { type BundledRule } from "../src/config/bundled-rules.ts";

/** `configDir` は起動したときの `CLAUDE_CONFIG_DIR`。`claude agents` はプロファイルごとに別の一覧を返す。 */
type Job = {
  id: string;
  sessionId: string;
  pid: number | null;
  configDir?: string;
  /** 起動したときの `sessionId`。`/clear` で `sessionId` が替わっても、止めるとこれに戻る。 */
  first?: string;
  /** `/clear` の後に止めたときの、替わった後の `sessionId`。再開すると、この会話で起きる。 */
  resumeSessionId?: string;
};

export const repo = (name: string, group: string | null = null): Repo => ({
  name,
  displayName: name === "a" ? "表示A" : name,
  emoji: "💻",
  fullName: `o/${name}`,
  path: `/p/${name}`,
  group,
});

/** テストが読み書きする状態。テストのファイルからは `h.<名前>` で読み書きする。各テストの前に `useManagerHarness` の beforeEach が戻す。 */
type HarnessState = {
  jobs: Job[];
  calls: string[][];
  /** `claude auth status --json` の答え。`CLAUDE_CONFIG_DIR`（既定のプロファイルは "default"）ごと。なければ期限の遠いサインイン。"throw" なら呼び出しが投げる。 */
  authStatus: Record<string, { loggedIn: boolean; authMethod: string; loginExpiresAt: string | null; email?: string; orgName?: string; subscriptionType?: string } | "throw">;
  /** `claude auth status` に渡した `CLAUDE_CONFIG_DIR`。 */
  authCalls: Array<string | undefined>;
  /** `claude agents` を呼んだ回数。 */
  agentsCalls: number;
  /** `claude agents` 以外の呼び出しに渡した `CLAUDE_CONFIG_DIR`。 */
  configDirs: Array<string | undefined>;
  nextJob: number;
  nextPid: number;
  resumeOutput: ((sessionId: string) => string) | null;
  startFailure: string | null;
  /** 起動（start・resume）を受けたときに先に走らせる。 */
  startHook: (() => Promise<void>) | null;
  /** `claude agents` に出さないバックグラウンドセッション（起動したがセッションが見えない）。`claude stop` は受ける。 */
  hiddenJobs: Set<string>;
  /** あれば、`claude stop` がこの文で失敗する。 */
  stopFailure: string | null;
  /** あれば、`claude agents` がこの文で失敗する。 */
  agentsFailure: string | null;
  /** あれば、この設定のディレクトリ（`profileDir`）の `claude agents` だけが失敗する。 */
  agentsFailureDir: string | null;
  /** `gh` の呼び出し。既定は空の一覧。 */
  gh: GhExec;
  /** `gh api user` が返す den を動かしているアカウント。null なら失敗する。既定は `cognitom-bot`。`viewerCalls` はその呼び出しの数。 */
  ghViewer: string | null;
  viewerCalls: number;
  /** 作業ディレクトリごとの今のブランチ（追跡先のない、そのブランチ名で PR を引くもの）。 */
  branches: Record<string, string>;
  /** 作業ディレクトリごとの、gh が PR を引く先。あれば `branches` より先に使う。 */
  heads: Record<string, PullHead | null>;
  /** `claude --version` が返すバージョン。null なら失敗する。`versionCalls` はその呼び出しの数。 */
  claudeVersion: string | null;
  versionCalls: number;
  /** PATH の `claude` の実体（`LocateClaude`）。null なら辿れない。 */
  claudeBinary: string | null;
  dir: string;
  /** 最後に作った manager の記録の表（`den.db`）。 */
  events: Events | undefined;
  /** 最後に作った manager の会話の表。要約は本文の頭に「要約: 」を付けたもの。 */
  messages: Messages | undefined;
  /** den の時計。起動し直しても（1 つのテストで manager を作り直しても）進み続ける。 */
  clock: number;
  /** 次に作る manager の解析器。なければ既定のもの。 */
  analyzer: Analyzer | undefined;
  /** 次に作る manager の、1 回の見回りでトランスクリプトの解析に使う時間の上限。なければ既定。 */
  talkBudget: number | undefined;
  /** あれば、次に作る manager はトランスクリプトへの書き込みを見張る。 */
  watchTranscripts: ConstructorParameters<typeof Manager>[0]["watchTranscripts"];
  /** あれば、manager がリポジトリの一覧を読むとこの文で失敗する。 */
  reposFailure: string | null;
  /** 次に作る manager の、den を動かしているアカウントのほかに信頼するアカウント。 */
  trusted: string[];
  /** 連絡係を持つ den にするか（`request_review` のテストだけ）。 */
  liaisonOn: boolean;
  /** あれば、次に作る manager は人格の裏のコマンドをこれで止める。省けば、裏のコマンドはないことにする（偽の pid で、本物のプロセスを止めない）。 */
  processes: Processes | undefined;
  /** 次に作る manager の引き継ぎの置き場所。省けば `<dir>/handoffs`。 */
  handoffDir: string | undefined;
  /** あれば、次に作る manager は人格のメモリをここ（`<memoryRoot>/<短縮名>`）に置く。 */
  memoryRoot: string | undefined;
  /** あれば、次に作る manager はこの同梱ルールを `<memoryRoot>/_den/` に置いて MEMORY.md に並べる。 */
  bundledRules: BundledRule[] | undefined;
  /** あれば、次に作る manager は正本（`<dir>/config`）を持ち、この偽の git でコミットする。 */
  canonGit: FakeGit | undefined;
  /** あれば、次に作る manager はサポート（`support.ts`）を持つ。 */
  support: { dir: string; denCommands?: string[] } | undefined;
  /** 次に作る manager に会議（`meeting.json`）を持たせるか。 */
  meetingOn: boolean;
  /** 次に作る manager に速報（`report.ts`）を持たせるか。 */
  reportOn: boolean;
  /** ブラウザの通知（`push.ts`）で送ったもの（宛先と中身）。web-push では送らない。 */
  pushSent: Array<{ endpoint: string; payload: Record<string, unknown>; subject: string }>;
  /** 宛先ごとに、送ると返す失敗のステータスコード。 */
  pushFail: Record<string, number>;
  /** あれば、次に作る manager は Claude にサインインし直すのに、これ（`claude auth login` の代わりなど）を使う。 */
  signin: ConstructorParameters<typeof Manager>[0]["signin"];
  /** メッセージを受けるソケットを持っているプロセスの pid。 */
  socketPids: Set<number>;
  /** Remote Control のセッションを持たないバックグラウンドセッション。 */
  noBridge: Set<string>;
  /** `fakeGh` が、PR の変化量で聞かれた番号を残す。 */
  diffCalls: string[][];
  /** `fakeGh` が、閉じた PR を残すために聞かれた番号を残す。 */
  closedCalls: string[][];
  /** `fakeGh` が、PR の変化量の問い合わせに失敗するか。 */
  failDiffs: boolean;
  /** `fakeGh` が、呼んだ引数を残す。 */
  ghCalls: string[][];
  /** `issueLookup` が、引いた番号を残す。 */
  lookups: number[];
};

// 値のないものは、各テストの前に beforeEach が入れる
export const h = {
  agentsCalls: 0,
  clock: 1_000_000,
  reposFailure: null,
  trusted: [],
  liaisonOn: false,
  meetingOn: false,
  reportOn: false,
  pushSent: [],
  pushFail: {},
  diffCalls: [],
  closedCalls: [],
  failDiffs: false,
} as Partial<HarnessState> as HarnessState;

const exec: Exec = async (args, { configDir }) => {
  const mine = h.jobs.filter((job) => job.configDir === configDir);
  if (args[0] === "--version") {
    h.versionCalls++;
    if (h.claudeVersion === null) return { code: 1, stdout: "", stderr: "claude が見つかりません" };
    return { code: 0, stdout: `${h.claudeVersion} (Claude Code)\n`, stderr: "" };
  }
  if (args[0] === "auth") {
    // 既定は期限の遠いサインイン。プロファイル（`CLAUDE_CONFIG_DIR`。既定は "default"）ごとに `authStatus` で替える
    const status = h.authStatus[configDir ?? "default"] ?? { loggedIn: true, authMethod: "claude.ai", loginExpiresAt: "2099-01-01T00:00:00.000Z" };
    h.authCalls.push(configDir);
    if (status === "throw") throw new Error("claude を起動できません");
    return { code: status.loggedIn ? 0 : 1, stdout: JSON.stringify(status), stderr: "" };
  }
  if (args[0] === "agents") {
    h.agentsCalls++;
    if (h.agentsFailure) return { code: 1, stdout: "", stderr: h.agentsFailure };
    if (h.agentsFailureDir !== null && configDir === h.agentsFailureDir) return { code: 1, stdout: "", stderr: "agents を読めません" };
    return { code: 0, stdout: JSON.stringify(mine.filter((job) => !h.hiddenJobs.has(job.id)).map(({ id, sessionId, pid }) => ({ id, sessionId, pid, cwd: "/p" }))), stderr: "" };
  }
  h.calls.push(args);
  h.configDirs.push(configDir);
  if (args[0] === "stop") {
    if (h.stopFailure) return { code: 1, stdout: "", stderr: h.stopFailure };
    const job = mine.find((row) => row.id === args[1]);
    if (job) {
      job.pid = null;
      if (job.first !== undefined && job.sessionId !== job.first) {
        job.resumeSessionId = job.sessionId;
        job.sessionId = job.first;
      }
    }
    return { code: 0, stdout: `stopped ${args[1]}`, stderr: "" };
  }
  if (args[0] === "rm") return { code: 0, stdout: "", stderr: "" };
  if (h.startHook) await h.startHook();
  if (h.startFailure) return { code: 1, stdout: "", stderr: h.startFailure };
  const at = args.indexOf("--resume");
  if (at >= 0 && !args.includes("--fork-session")) {
    const sessionId = args[at + 1]!;
    if (h.resumeOutput) return { code: 0, stdout: h.resumeOutput(sessionId), stderr: "" };
    const job = mine.find((row) => row.sessionId === sessionId);
    if (!job && mine.some((row) => row.resumeSessionId === sessionId)) {
      // `/clear` の後の id で再開すると、保存済みのオプションを持たない別のジョブになる
      const id = (h.nextJob++).toString(16).padStart(8, "0");
      h.jobs.push({ id, sessionId, pid: h.nextPid++, configDir });
      return { code: 0, stdout: `backgrounded · ${id} · x`, stderr: "" };
    }
    if (!job) return { code: 1, stdout: "", stderr: `No conversation found: ${sessionId}` };
    job.pid = h.nextPid++;
    if (job.resumeSessionId !== undefined) job.sessionId = job.resumeSessionId;
    return { code: 0, stdout: `backgrounded · ${job.id} · x`, stderr: "" };
  }
  const id = (h.nextJob++).toString(16).padStart(8, "0");
  h.jobs.push({ id, sessionId: `${id}-session`, first: `${id}-session`, pid: h.nextPid++, configDir });
  return { code: 0, stdout: `backgrounded · ${id} · x`, stderr: "" };
};

/** 緊急停止で止める裏のコマンドの偽物。既定は、裏のコマンドがない。 */
export const fakeProcesses = (over: Partial<Processes> = {}): Processes => ({
  lineage: async (pids) => new Set(pids),
  under: async () => [],
  killDocker: async () => undefined,
  stop: async () => [],
  ...over,
});

/** あれば、次に作る manager はこれを `repos.json`（`reposFile`）として持つ。 */
let listedFile: ReposFile | undefined;
export const meetingFile = () => join(h.dir, "state", "meeting.json");
/** 速報の md を置く、設定のディレクトリの `reports/`。 */
export const reportsDir = () => join(h.dir, "config", "reports");
/** サポートに `--settings` で渡す設定のファイル。 */
export const supportSettingsFile = () => join(h.dir, "state", "support", "settings.json");
/** 起動の引数から、システムプロンプトに足した指示（`--append-system-prompt`）。 */
export const systemPromptOf = (args: string[]) => {
  const at = args.indexOf("--append-system-prompt");
  expect(at).toBeGreaterThanOrEqual(0);
  return args[at + 1]!;
};

/** 最後に作った manager の、まだ終わっていない処理（`pendingName`）。den.db を閉じる前に、終わるのを待つ（`closeEvents`）。 */
let lastPending: Map<number, string> | undefined;
/** 最後に作った manager の、閉じた PR と issue の取得（`Work` が待たずに走らせる）。den.db を閉じる前に、落ち着くのを待つ。 */
let lastWork: Work | undefined;
/** 最後に作った manager。den.db を閉じる前に、書き込みの見張りをやめさせる。 */
let lastManager: Manager | undefined;
let nextPending = 0;

/**
 * manager が待たずに走らせる処理のうち、ロックの外で走らせるもの（`void this.…` や `.catch` だけを付けて呼ぶもの、作られた PR をキューに入れるかを決める `QueueDesk.claimCreatedPulls`、起動を待つ処理の `PersonaDesk.checkStarting`、速報の `reportTick`、設定のコミットの `commitCanon`、サインインの期限の `loginTick`、日記が届いた後の担当の起動の `PowerDesk.startWaited`）。
 * ロックに積むものは、切り出した処理（`src/desk/*-desk.ts`）が積むものも数えるように、`Core.locked` で数える。
 * GitHub への問い合わせ（`GithubDesk` の `pollRepo`・`refreshDiffs`）と、会話の要約（`Messages.digestPending`）とブラウザの通知（`Pushes.notify`）も、待たずに走らせる。どれも `manager` で `track` に渡す。`TRACKED_MEETINGS` は `MeetingDesk` のもの。
 */
const TRACKED_MEETINGS = ["syncShared", "reportTick"] as const;

/**
 * 残った処理の名前。走らせた manager か切り出した処理の関数（呼び出し元から 2 つ。`Core.locked` は除く）と、テストのどの行から走らせたか。
 * `return this.locked(…)` の関数は末尾呼び出しで呼び出し元に残らないので、manager の関数が分からなければ、ロックに積んだ処理の最初の行を添える。
 */
function pendingName(method: string, args: unknown[], stack: string): string {
  const frames = stack.split("\n").slice(2).map((line) => /at (?:async )?(\S+) \((.*):(\d+):\d+\)/.exec(line) ?? /at ()(.*):(\d+):\d+/.exec(line)).filter((match) => match !== null);
  const own = frames.filter(([, name, path]) => /\/src\/(manager|desk\/[a-z-]+-desk)\.ts$/.test(path!) && !/(^|\.)locked$/.test(name!)).slice(0, 2).map(([, name]) => name);
  const from = frames.find(([, , path]) => path!.includes("/test/") && !path!.endsWith("/manager-harness.ts"));
  const body = method === "locked" ? String(args[0]).split("\n").map((line) => line.trim()).find((line) => line !== "" && !/^(async )?\(\) => \{$/.test(line))?.slice(0, 80) : undefined;
  const what = method === "locked" ? (own.length > 0 ? own.join(" ← ") : `ロックに積んだ「${body ?? "?"}」`) : [method, ...own].join(" ← ");
  return [what, from ? `${basename(from[2]!)}:${from[3]} から` : null].filter(Boolean).join(" ");
}

/** `target` の `method` を呼ぶたびに、返した Promise が終わるまで `pending` に名前（`pendingName`）で残すようにする。 */
function track(target: object, method: string, pending: Map<number, string>) {
  const inner = target as Record<string, (...args: unknown[]) => unknown>;
  const original = inner[method]!.bind(target);
  inner[method] = (...args) => {
    const id = nextPending++;
    pending.set(id, pendingName(method, args, new Error().stack ?? ""));
    const done = () => pending.delete(id);
    let result: unknown;
    try {
      result = original(...args);
    } catch (error) {
      // 同期で投げたら、何も残っていない
      done();
      throw error;
    }
    Promise.resolve(result).then(done, done);
    return result;
  };
}

/**
 * 最後に作った manager が待たずに走らせた処理（`track` で数えるもの。待たずに返すオンや、日記が届いた後の担当の起動、会話の要約）が終わるのを待ってから、den.db を閉じる。
 * 待たずに閉じると、残った処理が閉じた den.db に書こうとして失敗する。1 秒で終わらなければ、den.db を閉じてから（残った処理を次のテストに持ち越さない）、残った処理の名前を添えて失敗する。
 */
async function closeEvents() {
  lastManager?.transcriptDesk.stopWatching();
  lastManager = undefined;
  const pending = lastPending ?? new Map<number, string>();
  const work = lastWork;
  lastPending = undefined;
  lastWork = undefined;
  const until = Date.now() + 1_000;
  let workIdle = work === undefined;
  void work?.closedIdle().then(() => (workIdle = true), () => (workIdle = true));
  while ((pending.size > 0 || !workIdle) && Date.now() < until) await Bun.sleep(5);
  h.events?.close();
  const left = [...new Set(pending.values()), ...(workIdle ? [] : ["Work の閉じた PR と issue の取得"])];
  if (left.length > 0) throw new Error(`manager が待たずに走らせた処理が 1 秒で終わりません: ${left.join("、")}。テストの中で終わるのを待ってください`);
}

export async function manager(repos: Repo[] | (() => Promise<Repo[]>), maxOnline = 10, caffeinate = 5) {
  // 前の manager の残った処理が personas.json を書き終えてから読む
  await closeEvents();
  const store = new Store(join(h.dir, "personas.json"));
  await store.load();
  h.events = new Events(join(h.dir, "den.db"));
  // テストの den.db は消えてよいので、書くたびにディスクへ書き切るのを待たない（記録を何百件も足すテストが、並列に走らせると 5 秒を超える）
  h.events.database.exec("PRAGMA synchronous = OFF;");
  loadMarks(store, h.events);
  const peers = new Peers(join(h.dir, "peers.json"));
  await peers.load();
  h.messages = new Messages(h.events, async ({ body }) => ({ act: "report", doer: "self", line: `要約: ${body}` }), {}, async ({ body }) => `結果の要約: ${body}`);
  const instance = new Manager({
    peers,
    claude: new Claude(exec, async () => h.claudeBinary),
    store,
    events: h.events,
    messages: h.messages,
    repos: async () => {
      if (h.reposFailure) throw new Error(h.reposFailure);
      return typeof repos === "function" ? repos() : repos;
    },
    claudeDir: join(h.dir, ".claude"),
    claudeConfig: join(h.dir, ".claude.json"),
    logDir: join(h.dir, "logs"),
    handoffDir: h.handoffDir ?? join(h.dir, "handoffs"),
    ...(h.memoryRoot ? { memoryRoot: h.memoryRoot } : {}),
    ...(h.bundledRules ? { bundledRules: h.bundledRules } : {}),
    caffeinate,
    maxOnline,
    contextLimit: 1000,
    // 本物の claude -p で作り直さない（ルールを作れなかったことにする）
    filters: new FilterDesk({ configDir: join(h.dir, "config"), build: async () => ({ toml: null, judgments: [], skipped: [] }), log: () => undefined }),
    configDir: join(h.dir, "config"),
    now: () => (h.clock += 1),
    isAlive: (pid) => h.jobs.some((job) => job.pid === pid),
    processes: h.processes ?? fakeProcesses(),
    // 名前が -unreadable で終わる場所は、あるかどうかを確かめられない（stat が投げる）
    dirExists: async (path) => {
      if (path.endsWith("-unreadable")) throw new Error(`EACCES: ${path}`);
      return !path.endsWith("/missing");
    },
    readBridgeId: async (job) => (h.noBridge.has(job) ? null : `session_${job}`),
    messagingSocket: async (pid) => (h.socketPids.has(pid) ? `/run/user/1000/cc-socks/${pid}.sock` : null),
    delay: async () => undefined,
    // den を動かしているアカウント（gh api user）は ghViewer で答え、gh には渡さない
    work: new Work(async (args) => {
      if (args[0] !== "api" || args[1] !== "user") return h.gh(args);
      h.viewerCalls++;
      return h.ghViewer === null ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: JSON.stringify({ login: h.ghViewer }), stderr: "" };
    }, () => h.clock, new ClosedPulls(h.events.database), 0, new ClosedIssues(h.events.database)),
    pullHead: async (cwd) => (cwd in h.heads ? h.heads[cwd]! : h.branches[cwd] ? { kind: "branch", branch: h.branches[cwd], repo: null } : null),
    ...(h.liaisonOn ? { liaison: { state: "running", ensure: async () => undefined, accepts: (gen: string | null) => gen !== "前の印" } as unknown as Liaison } : {}),
    analyzer: h.analyzer,
    talkBudget: h.talkBudget,
    watchTranscripts: h.watchTranscripts,
    trustedAccounts: h.trusted,
    push: {
      send: async (sub, payload, vapid) => {
        if (h.pushFail[sub.endpoint]) throw Object.assign(new Error("push failed"), { statusCode: h.pushFail[sub.endpoint] });
        h.pushSent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), subject: vapid.subject });
      },
    },
    ...(h.signin ? { signin: h.signin } : {}),
    ...(h.canonGit ? { canon: new Canon({ dir: join(h.dir, "config"), run: h.canonGit.run, gh: h.canonGit.gh }) } : {}),
    ...(listedFile ? { reposFile: listedFile } : {}),
    ...(h.support ? { support: { settingsFile: supportSettingsFile(), ...h.support } } : {}),
    ...(h.meetingOn ? { meeting: new Meeting({ file: meetingFile(), now: () => h.clock }), reports: new ReportShelf(reportsDir()) } : {}),
    ...(h.reportOn
      ? {
          report: new Reporter({
            claude: new Claude(exec, async () => h.claudeBinary),
            file: join(h.dir, "state", "report.json"),
            dir: join(h.dir, "state", "report"),
            reportsDir: reportsDir(),
            claudeConfig: join(h.dir, ".claude.json"),
            profileDir: join(h.dir, ".claude"),
            debugFile: join(h.dir, "logs", "report.log"),
            now: () => h.clock,
            isAlive: (pid) => h.jobs.some((job) => job.pid === pid),
          }),
        }
      : {}),
  });
  lastManager = instance;
  lastPending = new Map();
  track(h.messages, "digestPending", lastPending);
  const inside = stateOf(instance);
  for (const method of TRACKED_MEETINGS) track(instance.meetingDesk, method, lastPending);
  for (const method of ["pollRepo", "refreshDiffs"]) track(instance.githubDesk, method, lastPending);
  track(instance.queueDesk, "claimCreatedPulls", lastPending);
  track(instance.canonDesk, "commitCanon", lastPending);
  track(instance.signinDesk, "loginTick", lastPending);
  track(instance.personaDesk, "checkStarting", lastPending);
  track(instance.powerDesk, "startWaited", lastPending);
  track(inside.core, "locked", lastPending);
  track(inside.pushes, "notify", lastPending);
  lastWork = inside.workState;
  await instance.mergeDesk.restoreMerges();
  return instance;
}

/** den がひと眠りを頼んで届けた形（`napDelivered`）にしてから、ひと眠りさせる。ひと眠りを受け付けるかの確かめは、専用のテストで見る。 */
export async function askedOyasumi(den: Manager, id: string, text: string) {
  const record = stateOf(den).core.store.get(id);
  if (record?.sessionId) record.napDelivered = record.sessionId;
  // ひと眠りの戻り値は記録を持たないので、記録と前のセッションの記録は get で読み直す
  const after = await den.napDesk.oyasumi(id, text);
  return den.eventDesk.get(after.id);
}

/**
 * o/a の PR をレビュー済みにする。レビューのスキルを呼んだ記録（a の記録）と、採用した指摘を 1 件。manager を作った後に呼ぶ。
 * 番号を省けば、マージの判定のテストで使う番号（#80〜#99）をすべてレビュー済みにする。
 * レビューを求める判定そのものは、トランスクリプトから読ませる専用のテストで見る。
 */
export function reviewed(...numbers: number[]) {
  const findings = new Findings(h.events!.database);
  for (const number of numbers.length > 0 ? numbers : Array.from({ length: 20 }, (_, index) => 80 + index)) {
    h.events!.add("a", { at: 0, kind: "tool", text: "code-review を使った", tags: ["tool"], url: `https://github.com/o/a/pull/${number}`, tool: "Skill", failed: 0 });
    const recorded = findings.record("o/a", number, null, number, [{ source: "skill", source_name: null, summary: "直す", scene: null, pre_existing: false }], 0);
    // 同じ PR に重ねて呼んでも、未定の指摘を残さない
    findings.set("o/a", number, recorded.findings[0]!.label, "fixed", null, null, 0);
  }
}

/** プロファイルのディレクトリ。null は既定。 */
export const profileDir = (group: string | null) => join(h.dir, group === null ? ".claude" : `.claude-${group}`);

/** 人格の最終活動を設定する。起動順に a0, a1, … のセッションを持つ。 */
export async function active(name: string, session: string, seconds: number, group: string | null = null) {
  const path = transcriptPath(profileDir(group), `/p/${name}`, session);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify({ type: "assistant", timestamp: new Date(seconds * 1000).toISOString() })}\n`);
}

/**
 * 各テストの前に、状態を戻して一時ディレクトリを作る。manager のテストのファイルの先頭で 1 回呼ぶ。
 * 各テストの後に、残った処理を待ってから den.db を閉じる（終わらなければ、そのテストを失敗にする。一時ディレクトリを消した後に書き戻させない）。
 */
export function useManagerHarness() {
  afterEach(closeEvents);
  beforeEach(async () => {
    h.dir = await mkdtemp(join(tmpdir(), "den-test-"));
    h.events = undefined;
    h.clock = 1_000_000;
    h.analyzer = undefined;
    h.talkBudget = undefined;
    h.watchTranscripts = undefined;
    h.reposFailure = null;
    h.trusted = [];
    h.liaisonOn = false;
    h.processes = undefined;
    h.handoffDir = undefined;
    h.memoryRoot = undefined;
    h.bundledRules = undefined;
    h.canonGit = undefined;
    listedFile = undefined;
    h.support = undefined;
    h.meetingOn = false;
    h.reportOn = false;
    h.pushSent = [];
    h.pushFail = {};
    h.signin = undefined;
    h.socketPids = new Set();
    h.noBridge = new Set();
    h.jobs = [];
    h.authStatus = {};
    h.authCalls = [];
    h.calls = [];
    h.configDirs = [];
    h.nextJob = 0xa0;
    h.nextPid = 100;
    h.resumeOutput = null;
    h.startFailure = null;
    h.startHook = null;
    h.hiddenJobs = new Set();
    h.stopFailure = null;
    h.agentsFailure = null;
    h.agentsFailureDir = null;
    h.ghViewer = "cognitom-bot";
    h.viewerCalls = 0;
    h.gh = async (args) => ({ code: 0, stdout: args[0] === "api" ? graphqlReply(graphqlOf(args).kind, []) : "[]", stderr: "" });
    h.branches = {};
    h.heads = {};
    h.claudeVersion = "2.1.3";
    h.versionCalls = 0;
    h.claudeBinary = "/v/2.1.3@1";
    await Bun.write(join(h.dir, ".claude.json"), "{}");
  });
}

export const readConfig = async () => (await Bun.file(join(h.dir, ".claude.json")).json()) as { projects?: Record<string, Record<string, unknown>> };

export const code = (promise: Promise<unknown>) => promise.then(() => null, (error: DenError) => error.code);
export async function transcriptOfA(rows: object[]) {
  const path = transcriptPath(profileDir(null), "/p/a", "000000a0-session");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
}

/** den が人格 `id` に、今（`clock`）ひと眠りの声かけを届けたことにする。 */
export function deliverNap(den: Manager, id: string) {
  const record = stateOf(den).core.store.get(id)!;
  record.napDelivered = record.sessionId!;
  record.napDeliveredAt = h.clock;
  return record;
}

/** 2026-11-16 の `hour` 時（den の手元の時刻）から `days` 日後。 */
export const day = (days: number, hour: number, minute = 0) => new Date(2026, 10, 16 + days, hour, minute).getTime();

/**
 * 自動のひと眠りの 3 つの条件がそろった den。メイン a のセッションを 11/16 の 10 時に始め、今は 11/17 の 9 時、最終活動は 11/17 の 6 時。
 * `last` で最終活動を、`liaison` で連絡係を持つかを変える。
 */
export async function napReady(options: { last?: number; liaison?: boolean } = {}) {
  h.liaisonOn = options.liaison ?? true;
  h.clock = day(0, 10);
  const den = await manager([repo("a")]);
  await online(den, "a");
  h.clock = day(1, 9);
  await active("a", "000000a0-session", (options.last ?? day(1, 6)) / 1000);
  return den;
}

/** 連絡係が受け取るひと眠りのお知らせの宛先。 */
export const napNotices = async (den: Manager) => (await den.noticeDesk.notices(0)).notices.filter((notice) => notice.text === NAP_TEXT).map((notice) => notice.persona);
/** 「おやすみなさいの声をかけた」の記録の数。 */
export const napAsks = async (den: Manager, id = "a") => (await den.eventDesk.get(id)).events.filter((event) => event.text === "おやすみなさいの声をかけた").length;

/** 正本の `repos.json`。 */
const canonRepos = () => join(h.dir, "config", "repos.json");

/** `repos.json`（既定は正本の場所）に項目を書く。文字列は短縮名で、`/p/<短縮名>` の `o/<短縮名>` にする。 */
export async function writeRepos(entries: Array<string | Record<string, unknown>>, file = canonRepos()) {
  const rows = entries.map((entry) => (typeof entry === "string" ? { path: `/p/${entry}`, repo: `o/${entry}`, name: entry } : entry));
  await Bun.write(file, JSON.stringify({ repos: rows }));
}

/** `file` の `repos.json` を読む manager を作る（`reposFile` にも渡す）。 */
export async function listedManager(file = canonRepos()) {
  listedFile = new ReposFile({ file, home: h.dir, run: async () => ({ code: 0, stdout: "", stderr: "" }) });
  const reposFile = listedFile;
  return manager(() => reposFile.read());
}

/** 人格のハートビートを続けて失敗させ、エラーの状態にする。 */
export const failHeartbeats = (id: string) => Bun.write(join(h.dir, "logs", `${id}.log`), "x Heartbeat failed\nx Heartbeat failed\nx Heartbeat failed\n");

/** ロックの後ろに積んだ処理（日記が届いた後の担当の起動など）が終わるまで待つ。見回りはロックの中で走るので、前に積んだ処理の後になる。 */
export const settleSplit = async (den: Manager) => {
  await den.tick();
  await den.tick();
};

export const transcriptOf = (name: string, session: string) => transcriptPath(profileDir(null), `/p/${name}`, session);

export async function append(name: string, session: string, ...rows: object[]) {
  const path = transcriptOf(name, session);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
}

export const peer = (name: string, from?: string) => ({
  type: "user",
  timestamp: new Date(500_000).toISOString(),
  origin: { kind: "peer", name, ...(from ? { from } : {}) },
  message: { role: "user", content: `<cross-session-message from="${name}">\n本文\n</cross-session-message>` },
});
export const send = (id: string, to: string) => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "SendMessage", input: { to, message: "本文" } }] },
});
/** 実際の結果は `is_error` を付けず、内容の text が `{"success":…,"message":…}` の JSON になる。 */
export const result = (id: string, error?: string) => ({
  type: "user",
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content: [{ type: "text", text: JSON.stringify(error ? { success: false, message: error } : { success: true, message: "Message sent" }) }],
      },
    ],
  },
});

/** 人格の事実の記録（送った・受けた・届かず・断られた）の文。メッセージの記録（全体の talk）は除く。 */
export async function talkOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.tags.includes("talk") && event.scope !== "den").map((event) => event.text);
}

/** 人格の記録のうち、メッセージの記録（本文を持つ全体の talk）。 */
export async function messagesOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.kind === "talk" && event.scope === "den");
}

/** リポジトリ `name` のコンソールに送る、書き換えのリビジョンが `rev` より後の書き換え。差分を出せなければ null。 */
export async function editsOf(den: Manager, name: string, rev: number) {
  const changes = await den.eventDesk.repoChanges(name, { events: h.events!.latest(), event_edits: rev });
  return changes.after === null ? null : changes.edits;
}

/** ツールの結果の記録。最上位に `permissionDecision` が付く。 */
export const decided = (id: string, decision: object, text = "Permission denied.") => ({
  type: "user",
  timestamp: new Date(600_000).toISOString(),
  permissionDecision: decision,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: text }] },
});
export const classifier = { decision: "reject", reasonCode: "classifier:auto-mode", reasonType: "classifier", source: "config", classifierCategory: "external_system_writes" };

/** Bash のツールの呼び出し。`input` は `command` と `description`。 */
export const bash = (id: string, command: string) => ({
  type: "assistant",
  timestamp: new Date(700_000).toISOString(),
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command, description: "説明" } }] },
});
/** Bash の結果。内容は標準出力と標準エラーをつないだ文で、失敗なら `is_error` が付き `Exit code` から始まる。 */
export const bashResult = (id: string, stdout: string, stderr = "", code = 0) => ({
  type: "user",
  timestamp: new Date(800_000).toISOString(),
  message: {
    role: "user",
    content: [{ tool_use_id: id, type: "tool_result", content: code ? `Exit code ${code}\n${[stdout, stderr].filter(Boolean).join("\n")}` : [stdout, stderr].filter(Boolean).join("\n"), is_error: code !== 0 }],
  },
  toolUseResult: { stdout, stderr, interrupted: false, isImage: false },
  permissionDecision: { decision: "accept", reasonCode: "classifier:auto-mode", reasonType: "classifier", source: "config" },
});

export async function githubOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.tags.includes("github")).map(({ text, tags, url }) => ({ text, tags, url: url ?? null }));
}

export const tool = (id: string, name: string, input: object, sidechain = false) => ({
  type: "assistant",
  timestamp: new Date(700_000).toISOString(),
  ...(sidechain ? { isSidechain: true } : {}),
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
});
export const fetchOf = (id: string, url: string, sidechain = false) => tool(id, "WebFetch", { url, prompt: "秘密の問い" }, sidechain);
export const toolResult = (id: string, text = "秘密の中身", error = false, sidechain = false) => ({
  type: "user",
  timestamp: new Date(800_000).toISOString(),
  ...(sidechain ? { isSidechain: true } : {}),
  message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: text, ...(error ? { is_error: true } : {}) }] },
  permissionDecision: { decision: "accept", reasonCode: "classifier:auto-mode", reasonType: "classifier", source: "config" },
});

export async function webOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.tags.includes("web")).map(({ text, tags, url }) => ({ text, tags, url: url ?? null }));
}

/** 人格のセッションのサブエージェントの記録 `<セッション>/subagents/<dir>agent-<id>.jsonl` に行を足し、横の meta.json（と forked-skill.json）を書く。 */
export async function appendSubagent(name: string, session: string, id: string, meta: object, rows: object[], options: { dir?: string; skill?: object } = {}) {
  const base = join(transcriptOf(name, session).replace(/\.jsonl$/, ""), "subagents", options.dir ?? "");
  await mkdir(base, { recursive: true });
  await appendFile(join(base, `agent-${id}.jsonl`), rows.map((row) => `${JSON.stringify({ ...row, isSidechain: true, agentId: id, sessionId: session })}\n`).join(""));
  await Bun.write(join(base, `agent-${id}.meta.json`), JSON.stringify(meta));
  if (options.skill) await Bun.write(join(base, `agent-${id}.forked-skill.json`), JSON.stringify(options.skill));
}

/** 解析を差し替えた解析器（`SLOW<ミリ秒>` で塞ぎ、`THROW` で例外を投げる）。テストの終わりに `close` する。 */
export function slowAnalyzer(worker = new URL("./slow-parse-worker.ts", import.meta.url).href): Analyzer {
  return new Analyzer({ worker });
}

/** `run` の間の console.error の 1 行目を集める。 */
export async function errorsOf(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines;
}

/** 実行中に届いたメッセージの記録（queued_command の添付）。 */
export const queued = (name: string, from: string, body: string, time: number) => ({
  type: "attachment",
  timestamp: new Date(time).toISOString(),
  attachment: {
    type: "queued_command",
    prompt: `<cross-session-message from="${name}">\n${body}\n</cross-session-message>`,
    origin: { kind: "peer", from, name, fromMode: "bridge", body },
  },
});

/** graphql の PR の 1 件。 */
export const pr = (number: number, state: string, repoFull = "o/a") => ({
  number,
  title: `PR ${number}`,
  state,
  url: `https://github.com/${repoFull}/pull/${number}`,
  headRefName: `fix/${number}`,
  closingIssuesReferences: { nodes: [] as object[] },
  isCrossRepository: false,
  createdAt: "2026-11-05T00:00:00Z",
  updatedAt: "2026-11-06T00:00:00Z",
  mergedAt: state === "MERGED" ? "2026-11-06T01:00:00Z" : null,
  closedAt: null as string | null,
});

type GraphqlKind = "issue list" | "pr list" | "pr view";

/** `gh api graphql` の問い合わせを、種類（`issue list`・`pr list`・`pr view`）とリポジトリと、1 件のときの番号かブランチで読む。 */
export function graphqlOf(args: string[]): { kind: GraphqlKind; repoFull: string; target?: string } {
  const value = (name: string) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
  const query = value("query")!;
  const kind = query.includes("pullRequests(first") ? "pr list" : query.includes("issues(first") ? "issue list" : "pr view";
  return { kind, repoFull: `${value("owner")}/${value("name")}`, ...(kind === "pr view" ? { target: value("number") ?? value("branch") } : {}) };
}
/** 呼んだ `gh` を `issue list o/a`・`pr view o/a 85` の形にする。 */
export const ghLabel = (args: string[]) => Object.values(graphqlOf(args)).join(" ");

/** graphql のレスポンスの形にする。`pr view` は番号で引いた 1 件（なければ null）。ブランチで引いたレスポンスは `pr list` の形。 */
export const graphqlReply = (kind: GraphqlKind, nodes: object[]) =>
  JSON.stringify({ data: { repository: kind === "pr view" ? { pullRequest: nodes[0] ?? null } : kind === "pr list" ? { pullRequests: { nodes } } : issueRepository(nodes) } });
/** issue の一覧のレスポンス: open なもの（`state` が OPEN）を `open` に、ほかを `closed` に分ける。 */
const issueRepository = (nodes: object[]) => {
  const isOpen = (node: object) => (node as { state?: string }).state === "OPEN";
  return { open: { nodes: nodes.filter(isOpen) }, closed: { nodes: nodes.filter((node) => !isOpen(node)) } };
};

/** 番号で issue を引く問い合わせ（issueOrPullRequest）か。 */
export const isIssueLookup = (args: string[]) => args.some((arg) => arg.includes("issueOrPullRequest"));

/**
 * リポジトリごとの PR と issue を返す `gh`。PR の 1 件は `pulls` から番号かブランチで引く。番号で引く issue は `issues` から引く（なければ、ない番号）。
 * 呼んだ引数を `ghCalls` に残す（issue を番号で引いたものと、閉じた issue を残すために番号で読んだものと、PR の変化量の問い合わせは除く）。
 * 変化量で聞かれた番号は `diffCalls` に残し、`failDiffs` なら失敗する。閉じた PR を残すために聞かれた番号は `closedCalls` に残す（ファイルを書いていない PR は、ファイルなしで返す）。
 */
export function fakeGh(pulls: Record<string, Array<ReturnType<typeof pr>>>, issues: Record<string, object[]> = {}) {
  h.ghCalls = [];
  h.diffCalls = [];
  h.closedCalls = [];
  h.failDiffs = false;
  h.gh = async (args) => {
    const { kind, repoFull, target } = graphqlOf(args);
    if (isIssueLookup(args)) {
      const node = (issues[repoFull] ?? []).find((row) => String((row as { number?: number }).number) === target);
      const stdout = JSON.stringify(node ? { data: { repository: { issueOrPullRequest: { __typename: "Issue", ...node } } } } : { data: { repository: { issueOrPullRequest: null } }, errors: [{ type: "NOT_FOUND" }] });
      return { code: node ? 0 : 1, stdout, stderr: "" };
    }
    const closedIssues = [...args.find((arg) => arg.startsWith("query="))!.matchAll(/ issue\(number: (\d+)\)/g)].map((match) => Number(match[1]));
    if (closedIssues.length > 0) {
      const found = closedIssues.map((number) => [`i${number}`, (issues[repoFull] ?? []).find((row) => (row as { number?: number }).number === number) ?? null]);
      return { code: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(found) } }), stderr: "" };
    }
    if (args.some((arg) => arg.includes("changedFiles"))) {
      const numbers = [...args.find((arg) => arg.startsWith("query="))!.matchAll(/pullRequest\(number: (\d+)\)/g)].map((match) => match[1]!);
      const closed = args.some((arg) => arg.includes("...pull ...size"));
      (closed ? h.closedCalls : h.diffCalls).push(numbers);
      const found = numbers.map((number) => {
        const row = (pulls[repoFull] ?? []).find((row) => String(row.number) === number);
        return [`p${number}`, row ? { ...(closed ? { changedFiles: 0, files: { nodes: [] } } : {}), ...row } : null];
      });
      return h.failDiffs ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(found) } }), stderr: "" };
    }
    h.ghCalls.push(args);
    if (kind === "pr view") {
      const rows = pulls[repoFull] ?? [];
      if (args.some((arg) => arg.startsWith("number="))) return { code: 0, stdout: graphqlReply(kind, rows.filter((row) => String(row.number) === target)), stderr: "" };
      // ブランチの open な PR を、fork から出たものも含めて作った新しい順に返す
      const byBranch = rows.filter((row) => row.headRefName === target && row.state === "OPEN").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { code: 0, stdout: graphqlReply("pr list", byBranch), stderr: "" };
    }
    return { code: 0, stdout: graphqlReply(kind, (kind === "pr list" ? pulls : issues)[repoFull] ?? []), stderr: "" };
  };
}

export async function pullEventsOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.text.includes("された") || event.text.includes("られた")).map(({ text, tags, url }) => ({ text, tags, url: url ?? null }));
}

/** 閉じた PR の取得が落ち着くまで待つ。 */
export const closedIdle = (den: Manager) => stateOf(den).workState.closedIdle();

/** `Manager` の中の状態のオブジェクト。 */
export const stateOf = (den: Manager) => (den as unknown as { state: State }).state;

/** 人格の記録の文とタイトル（タイトルがなければ null）。新しい順。 */
export async function titlesOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.map(({ text, title }) => [text, title ?? null]);
}

/** graphql の issue の 1 件。 */
export const issueNode = (number: number, state = "OPEN") => ({
  number,
  title: `issue ${number}`,
  state,
  url: `https://github.com/o/a/issues/${number}`,
  assignees: { nodes: [] },
  labels: { nodes: [] },
  updatedAt: "2026-11-06T00:00:00Z",
});

/** list_work の issue の番号と状態（`external`・`now`・`later`）を、番号の順に。 */
export const statusOf = async (den: Manager) =>
  (await den.issueDesk.work("a")).issues.map((issue) => [issue.number, issue.external ? "external" : issue.later ? "later" : "now"] as const).sort((a, b) => a[0] - b[0]);
/** 時刻（ミリ秒）を GitHub の時刻の形にする。 */
export const iso = (at: number) => new Date(at).toISOString();

/**
 * これからの `gh` で、番号で issue を引く問い合わせ（issueOrPullRequest）に `lookup` の答えで返す。
 * 答えは issue の状態（OPEN・CLOSED）か、PR（"PR"）か、失敗（"fail"）。答えのない番号は前の `gh` に任せる（`fakeGh` なら持っている issue から引き、なければない番号）。引いた番号を `lookups` に残す。
 */
export function issueLookup(lookup: Record<number, string>, createdAt: Record<number, string> = {}) {
  const inner = h.gh;
  h.lookups = [];
  h.gh = async (args) => {
    if (!isIssueLookup(args)) return inner(args);
    const number = Number(args.find((arg) => arg.startsWith("number="))!.slice(7));
    h.lookups.push(number);
    const found = lookup[number];
    if (found === "fail") return { code: 1, stdout: "", stderr: "HTTP 502" };
    // 答えのない番号は、前の gh（fakeGh なら持っている issue）に任せる
    if (found === undefined && !(number in lookup)) return inner(args);
    if (found === undefined) {
      const stdout = JSON.stringify({ data: { repository: { issueOrPullRequest: null } }, errors: [{ type: "NOT_FOUND", message: `Could not resolve to an issue or pull request with the number of ${number}.` }] });
      return { code: 1, stdout, stderr: "" };
    }
    // PR は「PR」（閉じた PR）か「PR:<状態>:<立てた人>」
    const pull = found.startsWith("PR") ? found.split(":") : null;
    const node = pull
      ? { __typename: "PullRequest", number, state: pull[1] ?? "CLOSED", url: `https://github.com/o/a/pull/${number}`, title: `PR ${number}`, ...(pull[2] ? { author: { login: pull[2] } } : {}) }
      : { __typename: "Issue", state: found, ...(createdAt[number] ? { createdAt: createdAt[number] } : {}) };
    return { code: 0, stdout: JSON.stringify({ data: { repository: { issueOrPullRequest: node } } }), stderr: "" };
  };
}

/** den を動かしているアカウントが、作成の記録（結果の時刻 800_000）のころに立てた issue。 */
export const madeNode = (number: number, title: string, extra: object = {}) => ({ ...issueNode(number), title, author: { login: "cognitom-bot" }, createdAt: iso(800_000), ...extra });

export const workingOf = async (den: Manager) => (await den.issueDesk.work("a")).issues.map((issue) => [issue.number, issue.working.map((row) => row.id)]);

/** 記録の時刻を、den の時計の今より後にする（den がその前に問い合わせ始めていない結果にする）。 */
export const fresh = <T extends object>(row: T) => ({ ...row, timestamp: new Date(h.clock + 1_000_000).toISOString() });
/** ロックの外で走らせた問い合わせが終わるのを待つ。 */
export const settle = () => Bun.sleep(10);

/**
 * コンソールへの送り出しと同じく、変化の通知を購読してリビジョンを読み直し、リビジョンが since と違うか、ms たつか、signal で止めるまで待って今のリビジョンを返す。
 * since がなければすぐ返す。since は持っているリビジョンだけを比べる。
 */
export async function waitChanges(den: Manager, id: string, since?: Partial<PanelVersions>, ms = 50_000, signal?: AbortSignal): Promise<PanelVersions> {
  const read = async () => (await den.eventDesk.repoVersions(id.split("--")[0]!)).versions;
  const differs = (v: PanelVersions) => !since || (Object.keys(since) as Array<keyof PanelVersions>).some((key) => since[key] !== undefined && since[key] !== v[key]);
  const now = await read();
  if (differs(now) || ms <= 0 || signal?.aborted) return now;
  return new Promise((resolve, reject) => {
    let done = false;
    const end = () => {
      done = true;
      stop();
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
    };
    const finish = () => {
      if (done) return;
      end();
      read().then(resolve, reject);
    };
    const stop = den.subscribe(() => {
      if (done) return;
      read().then((v) => {
        if (!done && differs(v)) {
          end();
          resolve(v);
        }
      }, (error) => {
        if (done) return;
        end();
        reject(error);
      });
    });
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/** コンソールのように変化の通知を購読する（見回りが一覧のハッシュを作るのは、待っている側があるときだけ）。返す関数で止める。 */
export async function watching(den: Manager, _id: string): Promise<() => void> {
  const stop = den.subscribe(() => {});
  await settle();
  return stop;
}

/** graphql の PR の 1 件で、閉じる issue のあるもの。 */
export const closing = (number: number, issues: number[], state = "OPEN") => ({
  ...pr(number, state),
  closingIssuesReferences: { nodes: issues.map((n) => ({ number: n, url: `https://github.com/o/a/issues/${n}`, repository: { name: "a", owner: { login: "o" } } })) },
});
export const issue = (number: number, state: string) => ({ number, title: `issue ${number}`, state, url: `https://github.com/o/a/issues/${number}`, assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-06T00:00:00Z" });

export async function mergeEventsOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events.filter((event) => event.text.startsWith("マージ権を")).map(({ text, tags, url }) => ({ text, tags, url: url ?? null }));
}

/** オンにした人格を、ハートビートを書いてオンラインになった形にする。 */
export async function online(den: Manager, id: string) {
  await den.powerDesk.turnOn(id);
  await Bun.write(join(h.dir, "logs", `${id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
}

/** マージ権が `at`（省くと今の `clock`）に変わったお知らせの文。 */
export function noticeText(lines: readonly string[], at = h.clock): string {
  const time = new Date(at).toLocaleTimeString("en-GB", { hour12: false });
  return ["den から、マージ権が変わったお知らせです。", ...lines.map((line) => `- ${time} ${line}`)].join("\n");
}

/** `run` の間の console.error を集める。 */
export async function quietly(run: () => Promise<void>): Promise<unknown[]> {
  const logged: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await run();
  } finally {
    console.error = original;
  }
  return logged;
}
