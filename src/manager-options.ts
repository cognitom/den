// den を起動するときの設定の型。`cli.ts` が渡し、`Manager` と部品（`desk/`）が使う。

import type { Claude } from "./claude/claude.ts";
import type { BundledRule } from "./config/bundled-rules.ts";
import type { Canon } from "./config/canon.ts";
import type { Liaison } from "./config/liaison.ts";
import type { Meeting } from "./config/meeting.ts";
import type { Repo, ReposFile } from "./config/repos.ts";
import type { FilterDesk } from "./desk/filter-desk.ts";
import type { NapHours } from "./desk/nap-desk.ts";
import type { Processes } from "./claude/processes.ts";
import type { ReportShelf } from "./report/report-shelf.ts";
import type { Reporter } from "./report/report.ts";
import type { CustomReporters } from "./report/reporters.ts";
import type { SigninOptions } from "./claude/signin.ts";
import type { Events } from "./state/events.ts";
import type { Messages } from "./state/messages.ts";
import type { Peers } from "./state/peers.ts";
import type { PushOptions } from "./state/push.ts";
import type { Store } from "./state/store.ts";
import type { Work } from "./state/work.ts";
import type { Analyzer } from "./transcript/analyze.ts";
import type { PullHead } from "./transcript/head.ts";

export type ManagerOptions = {
  claude: Claude;
  store: Store;
  /** 記録の表（`den.db`）。 */
  events: Events;
  /** メッセージの要約（`den.db`）。なければ要約を作らず、フラグも付けられない。 */
  messages?: Messages;
  repos: () => Promise<Repo[]>;
  /** den の設定ファイル `repos.json`。コンソールとサポートが使うリポジトリのツール（`list_repos`・`add_repo`・`preview_scan`・`edit_repo`・`clone_repo`）が使う。なければそのツールは `unavailable`。 */
  reposFile?: ReposFile;
  /** 既定のプロファイル。プロファイル `xxxx` は `<claudeDir>-xxxx` を使う。 */
  claudeDir: string;
  /** 作業ディレクトリを返すとき、ここを `~` に縮める。 */
  home?: string;
  /** 既定のプロファイルで Claude の workspace trust を記録する `~/.claude.json`。 */
  claudeConfig: string;
  logDir: string;
  /** ひと眠りの引き継ぎを置く。`<id>-<日時>.md` を書き、新しいセッションに読ませる。人格ごとに新しい `HANDOFF_KEEP` 本まで残す。 */
  handoffDir: string;
  /**
   * 人格のメモリの置き場所（`~/.config/den/memory`）。人格のセッションを新しく起動するとき（新しく起動する、ひと眠り、分ける）、
   * `<memoryRoot>/<短縮名>/` を `autoMemoryDirectory` に渡す。ないか空なら、起動するプロファイルの前の場所のファイルを写してから起動する。
   * なければ渡さない（プロファイルの既定の場所）。
   */
  memoryRoot?: string;
  /** 同梱ルール（#1300。`BUNDLED_RULES`）。メモリの置き場所の `_den/` に置き、各 `MEMORY.md` に共有のメモリと同じ形で並べる。なければ並べない。 */
  bundledRules?: readonly BundledRule[];
  /** 会議（#646）の設定と様子（`meeting.json`）。なければ `get_meeting`・`set_meeting_frequency` は `unavailable`。 */
  meeting?: Meeting;
  /** 速報（#1051）を書くレポートのセッション。なければ速報を作らない。 */
  report?: Reporter;
  /** カスタムのレポーター（#1062）。設定の `reporters/` のスクリプトを回し、Haiku が速報を書く。なければ回さない。 */
  reporters?: CustomReporters;
  /** 速報と日次のまとめの置き場所（設定の `reports/`）を読む棚。コンソールの「レポート」の画面が使う。なければ `list_reports`・`get_report` は `unavailable`。 */
  reports?: ReportShelf;
  /** den の設定（`~/.config/den/`）。ひと眠りで `handoffs/<id>.md` を上書きし、1 日に 1 回コミットする。なければしない。 */
  canon?: Canon;
  /** コンソールの「コマンドフィルター」の画面のツール（`list_filters` など）の内容。 */
  filters: FilterDesk;
  /** 設定のディレクトリ（`~/.config/den`）。ログフィルターの選択（`log.switch`）を読み書きする。 */
  configDir: string;
  /** 自動復帰の対象にする人数（活動の新しい順）。 */
  caffeinate: number;
  /** 同時にオンラインにできる人数（枠）。 */
  maxOnline: number;
  contextLimit: number;
  /** 連絡係。見回りのたびに動いているかを確かめ、止まっていれば起動する。渡さなければ連絡係を持たない。 */
  liaison?: Liaison;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  /** 緊急停止で、人格が裏で動かしているコマンドを辿って止める。既定は `/proc` を読む `processes`。 */
  processes?: Processes;
  dirExists?: (path: string) => Promise<boolean>;
  readBridgeId?: (jobId: string, claudeDir: string) => Promise<string | null>;
  /** プロセスの pid から、そのセッションがメッセージを受けるソケットのパス。なければ null。既定は `$XDG_RUNTIME_DIR/cc-socks/<pid>.sock` があるか見る。 */
  messagingSocket?: (pid: number) => Promise<string | null>;
  /** 待つ。既定は `Bun.sleep`。 */
  delay?: (ms: number) => Promise<void>;
  /** 受けたメッセージの送り主のアドレスと名前の対応（`peers.json`）。なければ保存しない対応を使う。 */
  peers?: Peers;
  /** リポジトリの issue と PR の状態。なければ `gh` を呼ぶものを使う。 */
  work?: Work;
  /** 番号もブランチもない `gh pr merge` が作業ディレクトリでマージする PR の引き先（`resolvePullHead`）。`until` までに決められなければ null。なければ git を呼ぶ。 */
  pullHead?: (cwd: string, until: number) => Promise<PullHead | null>;
  /** トランスクリプトの解析（Worker）。なければ den の中で使い回す既定のもの。テストで解析を差し替える。 */
  analyzer?: Analyzer;
  /** トランスクリプトの 1 回の読み取り（見回り、書き込みの見張りなど）で解析に使う時間の上限（ミリ秒）。既定は `transcript-desk.ts` の `TALK_BUDGET`。 */
  talkBudget?: number;
  /**
   * オンラインの人格のトランスクリプトへの書き込みを見張り、見回りを待たずに読む（`transcript-watch.ts`）。省けば見張らず、見回りだけで読む。
   * `settleMs` は書き込みをまとめる間、`activityMs` は最終活動とコンテキストの使用量を送り直す間隔（既定は `transcript-desk.ts` の `ACTIVITY_INTERVAL`）。
   */
  watchTranscripts?: { settleMs?: number; activityMs?: number };
  /** den を動かしているアカウントのほかに信頼する GitHub のアカウント（`DEN_TRUSTED_ACCOUNTS`）。このアカウントが変えたタイトル・本文では「外から」にしない。 */
  trustedAccounts?: string[];
  /** 人格がひと眠りを持ちかけてよい時刻（`DEN_NAP_HOURS`、`napHours`）。null か省けば終日。 */
  napHours?: NapHours | null;
  /**
   * 人格「🛟 サポート」（`support.ts`）。どのリポジトリにも属さず、`dir`（den の設定のディレクトリ）で既定のプロファイルで動く。なければ持たない。
   * `denCommands` は、サポートが `den` のほかに確かめずに使える den の実行ファイル。
   * `settingsFile` は、サポートに `--settings` で渡す設定を書くファイル（作業ディレクトリの外に置く）。
   */
  support?: { dir: string; settingsFile: string; denCommands?: string[] };
  /** ブラウザの通知（Web Push）の送り方と VAPID の送り手（`push.ts`）。省くと web-push で送る。 */
  push?: PushOptions;
  /** Claude にサインインし直す `claude auth login` の走らせ方と、`claude` の受け口への回し方（`signin.ts`）。省くと Bun で走らせ、fetch で回す。 */
  signin?: Pick<SigninOptions, "spawn" | "fetch" | "tmp" | "timeout" | "checkTimeout" | "keep" | "env">;
};
