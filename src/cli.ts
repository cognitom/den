import { randomBytes } from "node:crypto";
import { chmod, mkdir, unlink } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { Analyzer } from "./transcript/analyze.ts";
import { AuthStore } from "./web/auth-store.ts";
import { versionText } from "./maintenance/build-info.ts";
import { BUILD } from "./maintenance/build.ts";
import { Canon } from "./config/canon.ts";
import { Claude } from "./claude/claude.ts";
import { Liaison } from "./config/liaison.ts";
import { CLIENT_USAGE, isClientCommand, runClient } from "./api/client.ts";
import { checksJson, devEnv, doctor, envValue, formatChecks, httpGet, runCommand, socketGet } from "./maintenance/doctor.ts";
import { Events, loadMarks } from "./state/events.ts";
import { isDir } from "./config/fs-util.ts";
import { INIT_USAGE, runInit } from "./maintenance/init.ts";
import { trustedAccounts } from "./state/issue-state.ts";
import { WORK_INTERVAL } from "./desk/github-desk.ts";
import { mergeHook, refreshHook, UNREACHABLE } from "./api/hook.ts";
import { Manager } from "./manager.ts";
import { napHours } from "./desk/nap-desk.ts";
import { claudeDigest, claudeReturnDigest, Messages } from "./state/messages.ts";
import { relayMcp } from "./mcp/mcp-stdio.ts";
import { Peers } from "./state/peers.ts";
import { Meeting } from "./config/meeting.ts";
import { Reporter } from "./report/report.ts";
import { ReportShelf } from "./report/report-shelf.ts";
import { CustomReporters } from "./report/reporters.ts";
import { memoryRoot } from "./config/memory.ts";
import { BUNDLED_RULES } from "./config/bundled-rules.ts";
import { haltRequest, haltUrl, migrate } from "./maintenance/migrations.ts";
import { BUNDLED } from "./maintenance/migrations-bundled.ts";
import { ReposFile } from "./config/repos.ts";
import { userRulesDir } from "./filter/rules.ts";
import { FilterDesk } from "./desk/filter-desk.ts";
import { RULES_USAGE, runRules } from "./filter/rules-cli.ts";
import { denEnvFile, runService, SERVICE_USAGE } from "./maintenance/service.ts";
import { offPathDen } from "./config/support.ts";
import { handle, handleHalted, serveUnix } from "./api/server.ts";
import { Site, siteOrigin, webPort } from "./web/site.ts";
import { Store } from "./state/store.ts";
import { tailscaleHost } from "./web/tailscale.ts";
import { generateSecret, totpUri } from "./web/totp.ts";

const TICK_INTERVAL = 30_000;
const IDLE_TIMEOUT_SECONDS = 120;
const MAX_BODY = 1024 * 1024;
/** `POST /restart` で終わるときの終了コード。サービスの定義（`den service install`）がこれで起動し直す。 */
const RESTART_EXIT_CODE = 75;
const RESTART_GRACE = 5_000;
/** `tailscale status --json` を待つ間。 */
const TAILSCALE_TIMEOUT = 10_000;
/** 開発機の Tailscale の名前を読めなかったとき、読み直すまでの間。 */
const TAILSCALE_RETRY = 30_000;

const home = homedir();
const stateDir = process.env.DEN_STATE_DIR || join(home, ".local/state/den");
const authFile = join(stateDir, "auth.json");

async function serve(): Promise<void> {
  const socket = process.env.DEN_SOCKET || join(stateDir, "den.sock");
  const claudeDir = process.env.DEN_CLAUDE_DIR ?? join(home, ".claude");
  // 書いたら人格の一覧のリビジョンを増やす。書くのは要求を受けてからなので、manager はもうある
  const reposFile = new ReposFile({ file: reposPath(), home, run: runCommand, claudeDir, onWrite: () => manager.repoDesk.written() });
  // HTTP サーバーのホスト。DEN_WEB_HOST を書いていなければ、ソケットを立ててから開発機の Tailscale の自分の DNS 名を読む（下の openWeb）
  const writtenHost = process.env.DEN_WEB_HOST?.trim() || undefined;
  // doctor と同じ決め方。空なら 127.0.0.1
  const hostname = process.env.DEN_BIND?.trim() || "127.0.0.1";

  await mkdir(dirname(socket), { recursive: true, mode: 0o700 });
  await refuseIfRunning(socket);
  await unlink(socket).catch(() => undefined);

  // マイグレーション。未適用の手順を古い順に走らせる。止まったら人格を起こさず、コンソールに手順書を出すだけにする
  const halt = await migrate({ migrations: BUNDLED, context: { stateDir, configDir: userRulesDir(), home, log: (line) => console.log(`den: ${line}`) } });
  if (halt) return serveHalted({ socket, hostname, writtenHost, halt: { request: haltRequest(halt), url: haltUrl(halt) } });

  const store = new Store(join(stateDir, "personas.json"));
  await store.load();
  const events = new Events(join(stateDir, "den.db"));
  // 読み取り位置を den.db から入れる
  loadMarks(store, events);
  // メッセージの要約。既定のプロファイルの claude -p（Haiku）で、状態のディレクトリから呼ぶ
  // サブエージェントの結果の要約も同じ仕組みで作る
  const messages = new Messages(events, claudeDigest(stateDir), {}, claudeReturnDigest(stateDir));
  const peers = new Peers(join(stateDir, "peers.json"));
  await peers.load();
  const claude = new Claude();
  const claudeConfig = process.env.DEN_CLAUDE_CONFIG ?? join(home, ".claude.json");
  const manager: Manager = new Manager({
    peers,
    claude,
    store,
    events,
    messages,
    repos: () => reposFile.read(),
    reposFile,
    claudeDir,
    home,
    claudeConfig,
    logDir: join(stateDir, "logs"),
    handoffDir: join(stateDir, "handoffs"),
    // 人格のメモリの置き場所（設定のディレクトリの memory/）。リポジトリごとに memory/<短縮名>/ を、どのプロファイルのセッションにも渡す
    memoryRoot: memoryRoot(userRulesDir()),
    // 場面ごとのルール（prompts/rules/）。memory/_den/ に置き、共有のメモリと同じ形で MEMORY.md に並べる
    bundledRules: BUNDLED_RULES,
    // 会議（共有のメモリを見直す集まり）の頻度と様子
    meeting: new Meeting({ file: join(stateDir, "meeting.json") }),
    // 速報。材料は状態のディレクトリに置き（設定の git に入れない）、速報は設定のディレクトリの reports/ に den が移す。DEN_REPORT=false なら頼まず、カスタムのレポーターも回さない
    ...(process.env.DEN_REPORT === "false"
      ? {}
      : {
          report: new Reporter({
            claude,
            file: join(stateDir, "report.json"),
            dir: join(stateDir, "report"),
            reportsDir: join(userRulesDir(), "reports"),
            claudeConfig,
            profileDir: claudeDir,
            debugFile: join(stateDir, "logs", "report.log"),
          }),
          // カスタムのレポーター。定義は設定の reporters/、前回の出力は状態のディレクトリ、速報は設定の reports/。Haiku は状態のディレクトリから呼ぶ
          reporters: new CustomReporters({
            dir: join(userRulesDir(), "reporters"),
            stateDir: join(stateDir, "reporters"),
            reportsDir: join(userRulesDir(), "reports"),
          }),
        }),
    // コンソールの「レポート」の画面が読む速報と日次のまとめ（設定の reports/）。速報を頼まない den でも、残っている分は読める
    reports: new ReportShelf(join(userRulesDir(), "reports")),
    // 設定（~/.config/den/）。直近の日記を置き、1 日に 1 回 git にコミットする
    // GitHub のリポジトリにつなげば（den backup connect）、コミットの後に push してバックアップする
    canon: canonOf(),
    // コンソールの「コマンドフィルター」の画面。カスタムフィルターを保存したら、den filter build --user と同じ処理で作り直す
    filters: new FilterDesk({ configDir: userRulesDir() }),
    // ログフィルター（log.switch）の置き場所
    configDir: userRulesDir(),
    caffeinate: Number(process.env.DEN_CAFFEINATE ?? 5),
    maxOnline: Number(process.env.DEN_MAX_ONLINE ?? 10),
    contextLimit: Number(process.env.DEN_CONTEXT_LIMIT ?? 1_000_000),
    // 人格がしたことを、見回りを待たずにコンソールに出す
    watchTranscripts: {},
    // den を動かしているアカウントのほかに信頼する GitHub のアカウント（カンマか空白で区切る）
    trustedAccounts: trustedAccounts(process.env.DEN_TRUSTED_ACCOUNTS),
    // 人格がひと眠りを持ちかけてよい時刻（例: 9-18）。空なら終日
    napHours: napHours(process.env.DEN_NAP_HOURS),
    // 人格「🛟 サポート」。den の設定のディレクトリで動く
    support: {
      dir: userRulesDir(),
      // 利用者の設定の env なども入るので、den の状態のディレクトリに 0600 で置く
      settingsFile: join(stateDir, "support", "settings.json"),
      // PATH の den でない den（dist/den など）を動かしていれば、その実行ファイルも確かめずに使えるようにする
      denCommands: await offPathDen(process.execPath, Bun.which("den")),
    },
    // ブラウザの通知（Web Push）の VAPID の送り手は、コンソールの URL のオリジン（HTTP サーバーを開くまでは仮のもの）。送るのは人格が質問を登録した後なので、webOrigin はもうある
    push: { subject: () => webOrigin },
    // 連絡係。DEN_LIAISON=false なら起動しない
    ...(process.env.DEN_LIAISON === "false"
      ? {}
      : {
          liaison: new Liaison({
            claude,
            file: join(stateDir, "liaison.json"),
            cwd: join(stateDir, "liaison"),
            claudeConfig,
            socket,
            debugFile: join(stateDir, "logs", "liaison.log"),
            // 見回りで呼ぶので、manager はもうある
            polled: (): number | null => manager.noticeDesk.noticePolled,
            hold: (): Promise<boolean> => manager.noticeDesk.holdNotices(),
            release: (): void => manager.noticeDesk.releaseNotices(),
          }),
        }),
  });
  await manager.mergeDesk.restoreMerges();
  // 前の den のときから会議中なら閉じる（den の中の依頼は消えている）
  await manager.meetingDesk.closeStaleMeeting();

  const servers: Servers = [];
  const restart = restarter(servers);

  // daemon.web_origin。HTTP サーバーを開いたときに決める（それまでは null）。リクエストごとに今の値を渡す
  let webOrigin: string | null = null;
  servers.push(serveUnix(socket, IDLE_TIMEOUT_SECONDS, (request) => handle(manager, request, { restart, webOrigin, repos: reposFile })));
  await chmod(socket, 0o600);
  console.log(`den: ${socket}`);

  await openWeb({
    servers,
    hostname,
    writtenHost,
    site: (auth, origin) => new Site({ manager, auth, origin }),
    opened: (origin) => {
      webOrigin = origin;
    },
  });

  // 待ち受けを始めてから、まだ一度も起動していない（手でオフにしていない）サポートを起こす
  manager.powerDesk.wakeSupport().catch((error) => console.error("support: サポートを起こせません:", error));

  setInterval(() => {
    manager.tick().catch((error) => console.error("tick:", error));
  }, TICK_INTERVAL);
  // 起動直後の 1 回目は結果を持つだけで、記録にしない
  const pollWork = () => manager.githubDesk.pollWork().catch((error) => console.error("work:", error));
  void pollWork();
  setInterval(pollWork, WORK_INTERVAL);
}

/** 止めるときに閉じる待ち受け。 */
type Servers = { stop: () => Promise<void> }[];

/** `POST /restart` で呼ぶ。応答を返し終えてから待ち受けを止め、RESTART_EXIT_CODE で終わる。処理中のリクエストは待つが、待ちすぎない。 */
function restarter(servers: Servers): () => void {
  let restarting = false;
  return () => {
    if (restarting) return;
    restarting = true;
    console.log("den: 再起動します");
    setTimeout(async () => {
      await Promise.race([Promise.all(servers.map((server) => server.stop())), Bun.sleep(RESTART_GRACE)]);
      process.exit(RESTART_EXIT_CODE);
    }, 100);
  };
}

/**
 * HTTP サーバーを開く。DEN_WEB_HOST（writtenHost）を書いていれば、そのホストで開く。書いていなければ開発機の Tailscale の自分の DNS 名を読み、
 * 読めなければ間を置いて読み直して、読めた時点で開く。site は開くサイトを作る。opened は開いたときに Origin を受ける。
 */
async function openWeb(options: {
  servers: Servers;
  hostname: string;
  writtenHost: string | undefined;
  site: (auth: AuthStore, origin: string) => Site;
  opened?: (origin: string) => void;
}): Promise<void> {
  const { servers, hostname, writtenHost } = options;
  /**
   * ホストで HTTP サーバーを開く。開いたか、開かないと決まった（読めないホスト、自動で決めたホストで認証が未設定）なら true。
   * DEN_WEB_HOST を書いたのに認証が未設定なら終わる。
   */
  const openAt = async (host: string, written: boolean): Promise<boolean> => {
    const origin = siteOrigin(host);
    if (!origin) {
      console.error(`den: コンソールのホストをホスト名として読めません: ${host}`);
      return true;
    }
    const auth = await AuthStore.load(authFile);
    if (!auth) {
      if (written) {
        console.error("認証が未設定です。den setup-auth を実行してください");
        process.exit(1);
      }
      console.log(`den: 認証が未設定なので、コンソール（${origin}）は開きません。開くなら den setup-auth のあと再起動してください`);
      return true;
    }
    const site = options.site(auth, origin);
    const sitePort = webPort(process.env.DEN_WEB_PORT);
    servers.push(Bun.serve({
      hostname,
      port: sitePort,
      idleTimeout: IDLE_TIMEOUT_SECONDS,
      maxRequestBodySize: MAX_BODY,
      fetch: (request, server) => site.handle(request, server),
    }));
    options.opened?.(origin);
    console.log(`den: ${hostname}:${sitePort} → ${origin}`);
    return true;
  };

  if (writtenHost) {
    await openAt(writtenHost, true);
    return;
  }
  // 開発機の Tailscale の DNS 名。読めなければ（tailscaled がまだ起きていない、ログインしていない）、間を置いて読み直し、読めた時点で開く
  const readHost = () => tailscaleHost((args) => runCommand(args, undefined, { timeoutMs: TAILSCALE_TIMEOUT }));
  const tryOpen = async (): Promise<boolean> => {
    const host = await readHost();
    return host ? openAt(host, false) : false;
  };
  if (await tryOpen()) return;
  console.log("den: DEN_WEB_HOST がなく、ホストの Tailscale の名前も読めないので、コンソールはまだ開きません（読めたら開きます）");
  const retry = () => {
    setTimeout(() => {
      tryOpen().then(
        (done) => (done ? undefined : retry()),
        (error) => {
          console.error("den: コンソールを開けません:", error);
          retry();
        },
      );
    }, TAILSCALE_RETRY);
  };
  retry();
}

/**
 * マイグレーションが止まった den。人格を起こさず（personas.json と den.db を読まない）、Unix ソケット（/health と /restart）と
 * HTTP サーバー（「den の更新が止まっています」のページ）だけを動かす。
 */
async function serveHalted(options: { socket: string; hostname: string; writtenHost: string | undefined; halt: { request: string; url: string } }): Promise<void> {
  const { socket, halt } = options;
  const servers: Servers = [];
  const restart = restarter(servers);
  servers.push(serveUnix(socket, IDLE_TIMEOUT_SECONDS, async (request) => handleHalted(request, halt.request, { restart })));
  await chmod(socket, 0o600);
  console.log(`den: ${socket}（マイグレーションが止まっているので、人格を起こしません）`);
  await openWeb({ servers, hostname: options.hostname, writtenHost: options.writtenHost, site: (auth, origin) => new Site({ auth, origin, halt }) });
}

/** パスワードと TOTP の秘密鍵を作り、端末にだけ表示する。 */
async function setupAuth(force: boolean): Promise<void> {
  if (!force && (await AuthStore.load(authFile))) {
    console.error(`設定済みです: ${authFile}\n作り直すなら den setup-auth --force を実行してください（コンソールはログインし直しになります）`);
    process.exit(1);
  }
  const password = randomBytes(18).toString("base64url");
  const secret = generateSecret();
  await AuthStore.create(authFile, await Bun.password.hash(password), secret).save();
  console.log("パスワードマネージャと認証アプリに登録してください。表示はこの 1 回だけです。\n");
  console.log(`パスワード: ${password}`);
  console.log(`TOTP の秘密鍵: ${secret}`);
  console.log(`otpauth URI: ${totpUri(secret, "den")}`);
}

/** 環境を確かめる。要対応があれば 1、使い方の誤りは 2。 */
async function runDoctor(args: string[]): Promise<number> {
  const unknown = args.find((arg) => arg !== "--json");
  if (unknown) {
    console.error(`知らないオプションです: ${unknown}\n使い方: den doctor [--json]`);
    return 2;
  }
  const { dev, repoDir, problems } = devEnv(process.env, home);
  // サービスが読む den.env。なくてもよい。あるのに読めなければサービスの定義の項目で知らせる
  const { text: denEnv, error: denEnvError } = await readDenEnv();
  // リポジトリの .env は開発中だけ読む（den serve の値には使わず、den.env にコピーしていない値・食い違う値を知らせる）。読めなければ開発中のフラグの項目で知らせる（リポジトリがディレクトリでなければ、doctor がそれだけを知らせる）
  let envFile = "";
  if (repoDir && (await isDir(repoDir))) {
    const path = join(repoDir, ".env");
    try {
      envFile = await Bun.file(path).text();
    } catch (error) {
      problems.push({ detail: `${path} を読めません（${error instanceof Error ? error.message : String(error)}）`, fix: `${path} を .env.example から作るか、権限を確かめる` });
    }
  }
  // den serve の値は、サービスが読むのと同じ den.env から読む（空は、ないものとする）
  const value = (key: string) => envValue(denEnv, key);
  const checks = await doctor({
    home,
    repoDir,
    dev,
    devProblems: problems,
    which: (name) => Bun.which(name),
    self: process.execPath,
    reposFile: reposPath(),
    webHost: value("DEN_WEB_HOST"),
    env: process.env,
    webPort: value("DEN_WEB_PORT"),
    bind: value("DEN_BIND"),
    run: runCommand,
    socket: socketGet(process.env.DEN_SOCKET || join(stateDir, "den.sock")),
    http: httpGet,
    configDir: userRulesDir(),
    denEnvError,
    denEnvText: denEnv,
    repoEnvText: dev ? envFile : undefined,
    user: currentUser(),
  });
  console.log(args.includes("--json") ? checksJson(checks) : formatChecks(checks));
  return checks.some((check) => !check.ok) ? 1 : 0;
}

/** 今のユーザの名前（loginctl の Linger を確かめる）。取れなければ undefined で、確かめない。 */
function currentUser(): string | undefined {
  try {
    return userInfo().username || undefined;
  } catch {
    return undefined;
  }
}

/** サービスが読む `den.env`。なければ空。あるのに読めなければ、その理由。 */
async function readDenEnv(): Promise<{ text: string; error?: string }> {
  try {
    return { text: await Bun.file(denEnvFile(userRulesDir())).text() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { text: "" };
    return { text: "", error: error instanceof Error ? error.message : String(error) };
  }
}

/** 設定（`~/.config/den/`）。git と gh をそのまま動かす。 */
function canonOf(): Canon {
  return new Canon({
    dir: userRulesDir(),
    run: (args, cwd, options) => runCommand(["git", ...args], cwd, options),
    gh: (args, options) => runCommand(["gh", ...args], undefined, options),
  });
}

/** den の設定ファイル `repos.json` の場所。`DEN_REPOS` で替えられる。 */
function reposPath(): string {
  return process.env.DEN_REPOS ?? join(userRulesDir(), "repos.json");
}

/** den が `socket` で動いているか（`GET /health` に届くか）。`den serve` と `den init` が、重ねて動かさないために確かめる。 */
function denRunning(socket: string): Promise<boolean> {
  return fetch("http://den/health", { unix: socket }).then(() => true, () => false);
}

async function refuseIfRunning(socket: string): Promise<void> {
  if (await denRunning(socket)) {
    console.error(`den は動いています: ${socket}`);
    process.exit(1);
  }
}

const command = process.argv[2];
if (command === "--version") {
  console.log(versionText(BUILD));
} else if (command === "serve") {
  await serve();
} else if (command === "mcp") {
  // 標準入出力の MCP を den の Unix ソケットへ中継する（プラグインの .mcp.json が起動する）
  await relayMcp({
    socket: process.env.DEN_SOCKET || join(stateDir, "den.sock"),
    input: Bun.stdin.stream(),
    write: (line) => process.stdout.write(`${line}\n`),
  });
} else if (command === "setup-auth") {
  await setupAuth(process.argv.includes("--force"));
} else if (command === "hook" && process.argv[3] === "merge-check") {
  // 判定は JSON で返し、終了コードは常に 0
  const output = await mergeHook(await Bun.stdin.text(), { socket: process.env.DEN_SOCKET || join(stateDir, "den.sock") }).catch(() =>
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: UNREACHABLE } }),
  );
  if (output) console.log(output);
} else if (command === "hook" && process.argv[3] === "work-refresh") {
  // 何も書き出さず、den に届かなくても終了コードは 0
  await refreshHook(await Bun.stdin.text(), { socket: process.env.DEN_SOCKET || join(stateDir, "den.sock") }).catch(() => false);
} else if (command === "parse") {
  // 標準入力のトランスクリプトの行を、den と同じ Worker で読んで JSON で出す（まとめた実行ファイルで Worker が動くかを確かめる）
  const analyzer = new Analyzer();
  const bytes = new Uint8Array(await Bun.stdin.arrayBuffer());
  const { items, skipped, compactions } = await analyzer.talk(bytes.at(-1) === 0x0a ? bytes.subarray(0, -1) : bytes);
  console.log(JSON.stringify({ items, skipped, compactions }));
  analyzer.close();
} else if (command === "web-port") {
  // HTTP サーバーのポート（導入の手順で打つ tailscale serve の向き先）。den serve と同じ値になるよう、サービスが読む den.env だけから読む
  console.log(webPort(envValue((await readDenEnv()).text, "DEN_WEB_PORT")));
} else if (command === "init") {
  // 設定を用意する（den serve の前に打つ）。--sync なら GitHub にバックアップした設定を取り込み、人格の記録を戻す。
  // サービスの den serve は den.env の値で動くので、置き場所は den.env を先に見て、den serve と同じ所に書く
  const { text: denEnv } = await readDenEnv();
  const setting = (key: string) => envValue(denEnv, key) ?? (process.env[key] || undefined);
  const initStateDir = setting("DEN_STATE_DIR") || join(home, ".local/state/den");
  process.exitCode = await runInit(process.argv.slice(3), {
    canon: canonOf(),
    storeFile: join(initStateDir, "personas.json"),
    reposFile: new ReposFile({ file: setting("DEN_REPOS") ?? join(userRulesDir(), "repos.json"), home, run: runCommand, claudeDir: setting("DEN_CLAUDE_DIR") ?? join(home, ".claude") }),
    running: () => denRunning(setting("DEN_SOCKET") || join(initStateDir, "den.sock")),
    home,
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
} else if (command === "doctor") {
  process.exitCode = await runDoctor(process.argv.slice(3));
} else if (command === "service") {
  // 常駐のサービスの定義を書いて有効にする（just service-install が呼ぶ）
  process.exitCode = await runService(process.argv.slice(3), {
    home,
    configDir: userRulesDir(),
    user: currentUser(),
    which: (name, path) => Bun.which(name, { PATH: path }),
    run: (args) => runCommand(args),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
} else if (command === "filter") {
  // コマンドフィルター。標準フィルターを作るのは開発中（DEN_DEV=1）だけ。repoDir は開発中にだけ入る。作れない理由は problems
  const { repoDir, problems } = devEnv(process.env, home);
  process.exitCode = await runRules(process.argv.slice(3), {
    configDir: userRulesDir(),
    repoDir,
    devProblems: problems.map((problem) => `${problem.detail}（${problem.fix}）`),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
} else if (isClientCommand(command)) {
  process.exitCode = await runClient(command, process.argv.slice(3), {
    socket: process.env.DEN_SOCKET || join(stateDir, "den.sock"),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
} else {
  console.error(`使い方:\nden --version\n${INIT_USAGE}\nden serve\nden mcp\nden setup-auth [--force]\nden doctor [--json]\n${SERVICE_USAGE}\n${RULES_USAGE}\nden web-port\nden hook merge-check < フックの JSON\nden hook work-refresh < フックの JSON\nden parse < トランスクリプト\n${CLIENT_USAGE}`);
  process.exit(2);
}
