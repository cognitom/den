// 人格の様子を読む処理。`claude agents` とプロセス、状態（オフライン・接続中・オンライン・エラー）と一覧の行、自動復帰の対象、起動の終わりの見張り、宛先のアドレスと名前。
// マージ権は `MergeRights` から読む。ほとんどの部品から読まれる側なので、ほかの `*-desk.ts` を import せず、呼び返さない。
// セッションが替わったことと `claude agents` を読み終えたことは、イベント（`Signal`）で伝えるだけにし、受け手は `Manager` の組み立てで登録する。

import { stat } from "node:fs/promises";
import type { Changes } from "../state/changes.ts";
import { type Agent, type Claude, sessionUrl } from "../claude/claude.ts";
import { type Heartbeat, personaLogPath, readContextTokens, readHeartbeat, readLastActive, transcriptPath } from "../transcript/logs.ts";
import type { ManagerOptions } from "../manager-options.ts";
import type { MergeRight } from "../state/merge.ts";
import { groupLabel, type Profile, profileModel, profileOf } from "../config/profile.ts";
import type { Question } from "../state/questions.ts";
import { type Repo, sessionName, tilde } from "../config/repos.ts";
import { Signal } from "../state/signal.ts";
import type { State } from "../state/state.ts";
import type { PersonaOrigin, PersonaRecord, Store } from "../state/store.ts";
import { fileStamp } from "../transcript/subagents.ts";
import { addressesIn, addressOf, stripRef } from "../transcript/talk.ts";
import type { Directory } from "../transcript/transcript-read.ts";

/** `offline` はプロセスがない、`starting` は接続中（起動の終わりを待っている）、`online` は動いている、`error` はハートビートが続けて失敗している。 */
export type PersonaState = "offline" | "starting" | "online" | "error";

export type PersonaSummary = {
  id: string;
  repo: string;
  repo_full: string;
  display_name: string;
  emoji: string;
  role: string | null;
  /** null は既定のプロファイル（`~/.claude`）。 */
  group: string | null;
  /** リポジトリの既定のプロファイル（`repos.json`）。`group` と違えば、既定と別のプロファイルで動いている。 */
  repo_group: string | null;
  /** 作業ディレクトリ。ホームの下は `~/…` で書く。 */
  workdir: string;
  /** 担当を増やしたときの、引き継ぎ元の人格の id（なしは null）と時刻。メインと、設定から戻した担当は null。 */
  origin: PersonaOrigin | null;
  state: PersonaState;
  /** ハートビートを読めないとき false。`online` は不明の意味になる。 */
  connection_known: boolean;
  /** 返事待ち。答えを待つ質問か承認（`ask_question` で登録した `waiting` のもの。連絡は含めない）が 1 つでもある。人格の状態（オフラインも）によらない。 */
  awaiting_reply: boolean;
  /** 返事待ちのとき、答えを待つ質問と承認のうち一番新しいものの「#q<番号>: <文>」。なければ null。 */
  needs: string | null;
  /** 自動復帰の対象。 */
  caffeinate: boolean;
  /** コンソールの「ひと眠り（全員）」の依頼を取っておいている（次にオンにして同じセッションを再開したら頼み、届けたら外す。オンにしてから届けるまでの間も true）。 */
  nap_held: boolean;
  session_id: string | null;
  session_url: string | null;
  /**
   * 今のセッションにメッセージを送るアドレス（連絡係のお知らせと同じ）。プロセスのソケットがあれば `uds:<パス>`、なければ `bridge:session_…`。
   * プロセスがない（オフライン）か、どちらも分からなければ null。オンにし直す・ひと眠りで替わる。
   */
  address: string | null;
  last_active: number | null;
  /** コンテキストの使用量。セッションがないか、まだ応答がなければ null。 */
  context_usage: { tokens: number; ratio: number } | null;
  /** 人格のメニューで選んだモデル（`MODELS` の別名）。null はプロファイルの既定のモデル。 */
  model: string | null;
  /** 人格のプロファイルの既定のモデル（プロファイルの `settings.json` の `model`。`opus` や `claude-opus-…` など）。なければ null。 */
  profile_model: string | null;
  /** マージ権。den を起動し直したら、「イシュー」は残り、「すべて」は `none` に戻る。 */
  merge: MergeRight;
};

/**
 * ロックの中の操作（`turn_on`・`turn_off`・`split`・ひと眠り）の結果。一覧の行に圧縮回数を足したもの。
 * 呼んだ人格のコンテキストに収まるように、記録と前のセッションの記録は持たない（要るときは `get_persona` で読む）。
 */
export type PersonaStatus = PersonaSummary & {
  compactions: number | null;
};

/** 人格の一覧の `needs` に載せる質問の文の長さの上限（文字）。 */
export const NEEDS_MAX = 200;

/** `needs` に載せる質問の文。最初の行だけにし、`NEEDS_MAX` 字を超えたら切って「…」を付ける。 */
export function needsText(text: string): string {
  const line = text.split(/\r?\n/, 1)[0]!.trimEnd();
  const chars = [...line];
  return chars.length > NEEDS_MAX ? `${chars.slice(0, NEEDS_MAX).join("")}…` : line;
}

/** 接続中の人格がいて、変化を待っているコンソールがあるあいだ、起動の終わり（接続した）を確かめる間隔。 */
const STARTING_CHECK = 3_000;
/** 見回りで読まない、オフラインの人格のハートビート。 */
const NO_HEARTBEAT: Heartbeat = { known: false, failures: 0, lastSentAt: null };
/** ハートビートがこの回数続けて失敗したらエラー。 */
const ERROR_FAILURES = 3;
const STARTING_TIMEOUT = 60_000;
/**
 * 前の見回りでオンラインだった人格のプロセスが消えたとき、自動でオンにするまで待つ長さ。claude は自分の更新でセッションを落とし、
 * 同じバックグラウンドセッションのまま数秒で立て直す。その間に `--bg --resume` を打つとコピーが起動する。
 */
const RESPAWN_WAIT = 20_000;

export type PersonaDeskDeps = {
  state: State;
  claude: Claude;
  options: Pick<ManagerOptions, "claudeDir" | "claudeConfig" | "home" | "caffeinate" | "contextLimit" | "logDir" | "isAlive" | "readBridgeId" | "messagingSocket">;
};

export class PersonaDesk {
  /** 一覧を作る間に、`/clear` でセッションが替わってまだ引き継いでいない人格を見つけた。値は人格の id。 */
  readonly sessionCleared = new Signal<string>();
  /** `claude agents` を読み終えて、`lastAgents` に覚えた（`agentsOf`）。 */
  readonly agentsRead = new Signal();
  private readonly claude: Claude;
  private readonly store: Store;
  private readonly now: () => number;
  private readonly changes: Changes;
  private readonly options: PersonaDeskDeps["options"];
  /** プロセスが生きているか（`ManagerOptions.isAlive`）。 */
  readonly isAlive: (pid: number) => boolean;
  private readonly readBridgeId: (jobId: string, claudeDir: string) => Promise<string | null>;
  private readonly messagingSocket: (pid: number) => Promise<string | null>;
  /** 接続中の人格の id と、起動を始めた時刻。 */
  readonly starting = new Map<string, number>();
  /** ひと眠りの途中の人格。新しいセッションに替えて前のセッションを止めるまで、起動の終わりとみなさない。 */
  readonly napping = new Set<string>();
  /** 前の見回りでオンラインだった人格（id から、そのときのバックグラウンドセッションの ID）。 */
  readonly seenOnline = new Map<string, string>();
  /** オンラインから落ちたのを見て、立て直しを待っている人格（id から、落ちたのを見た時刻とバックグラウンドセッションの ID）。 */
  readonly respawning = new Map<string, { since: number; jobId: string }>();
  /**
   * オフラインの人格の id。見回りで覚え直し（`noteOffline`）、止めたら足し、起動が終わってプロセスがあれば外す（`stateOf`）。ホームの対応中に出すかに使う（`startedRows`）。
   * 接続中の人格は、ここにあっても出す。オンにし損ねたら、ここに残るので隠れる。
   */
  readonly offline = new Set<string>();
  /** プロファイルごとの、最後に読んだ `claude agents`（`order` は読み始めた順）。書き込みの見張りが、`claude agents` を呼ばずにオンラインかを見るのに使う。 */
  private readonly knownAgents = new Map<string | null, { order: number; agents: Agent[] }>();
  private agentsOrder = 0;
  /** 人格の id ごとの、最後に読んだコンテキストのトークン数と、読んだときのトランスクリプト。変わっていなければ読み直さない。 */
  private readonly contextCache = new Map<string, { path: string; stamp: string; tokens: number | null }>();
  /** 前の見回りで作った一覧の安定した項目のハッシュ。見回りで変わったら一覧のリビジョンを増やす。 */
  private tickKey: number | bigint | null = null;
  /** 返事待ちを決める答えを待つ質問を読めなかったことを、den のログに残した人格（`awaitingOf`）。 */
  private readonly awaitingWarned = new Set<string>();
  /** 起動の終わりを確かめる見張り（`watchStarting`）。 */
  private startingTimer: ReturnType<typeof setInterval> | null = null;
  private startingCheck = false;

  constructor(private readonly deps: PersonaDeskDeps) {
    this.claude = deps.claude;
    this.store = deps.state.core.store;
    this.now = deps.state.core.now;
    this.changes = deps.state.core.changes;
    this.options = deps.options;
    this.isAlive = deps.options.isAlive ?? processAlive;
    this.readBridgeId = deps.options.readBridgeId ?? readBridgeId;
    this.messagingSocket = deps.options.messagingSocket ?? messagingSocket;
  }

  /**
   * 人格のバックグラウンドセッションの、`/clear` で替わってまだ引き継いでいない新しいセッションの id。替わっていなければ null。
   * 止まっている間は、`claude agents` の `sessionId` が起動したときのものに戻るので、替わったとみなさない。
   */
  clearedSession(record: PersonaRecord, byJob: Map<string, Agent>): string | null {
    if (this.processOf(record, byJob) === null) return null;
    const next = this.agentOf(record, byJob)?.sessionId;
    return record.sessionId && next && next !== record.sessionId ? next : null;
  }

  /**
   * 人格の一覧。`/clear` で替わったばかりの人格は、新しいセッションの id を載せ（スキルは一覧の `session_id` で自分の人格を引く）、`sessionCleared` で伝える。
   * 引き継ぎはロックが要るので、受け手が裏で始め、終わりを待たない（起動や停止の間も、一覧を待たせない）。
   */
  async list(): Promise<PersonaSummary[]> {
    const repos = await this.deps.state.core.availableRepos();
    const entries = this.deps.state.core.records(repos);
    const before = new Map(entries.map(([record]) => [record.id, record.sessionId]));
    const byJob = await this.agentsOf(entries.map(([record]) => record));
    // 読む間に引き継いだ人格は、読んだ結果のほうが古いかもしれないので見ない
    const cleared = new Map(
      entries.flatMap(([record]) => {
        const next = record.sessionId === before.get(record.id) ? this.clearedSession(record, byJob) : null;
        return next === null ? [] : [[record.id, next] as const];
      }),
    );
    for (const id of cleared.keys()) this.sessionCleared.emit(id);
    const keep = await this.caffeinatedIds(entries);
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => {
        const row = await this.summary(record, repo, byJob, keep);
        return { ...row, session_id: cleared.get(record.id) ?? row.session_id };
      }),
    );
    return rows.sort((a, b) => a.repo.localeCompare(b.repo) || Number(a.role !== null) - Number(b.role !== null));
  }

  /** ロックの中の操作の結果（`PersonaStatus`）。`EventDesk.get` から記録と前のセッションの記録を除いたもの。 */
  async status(id: string): Promise<PersonaStatus> {
    return (await this.statusOf(id)).status;
  }

  /** 人格 `id`（`owner/repo` ならそのメイン）と、その一覧の行に圧縮回数を足したもの。 */
  async statusOf(id: string): Promise<{ record: PersonaRecord; repo: Repo; status: PersonaStatus }> {
    const [record, repo] = await this.deps.state.core.resolve(id);
    const byJob = await this.agentsOf([record]);
    const keep = await this.caffeinatedIds(this.deps.state.core.records(await this.deps.state.core.availableRepos()));
    const summary = await this.summary(record, repo, byJob, keep);
    // 圧縮回数と記録は、書き込みの見張りと見回りで読む。ここではトランスクリプトを読まない
    const mark = record.transcript?.sessionId === record.sessionId ? record.transcript : null;
    return { record, repo, status: { ...summary, compactions: mark ? mark.compactions : null } };
  }

  /**
   * リポジトリの、一覧にいるオフラインでない人格が対応中にした issue の行（番号の順）。`names` はリポジトリの人格の名前。
   * オフラインの人格の対応中は外さずに、ホームに出さない。接続中と、claude の立て直しを待つ間の人格は出す。
   */
  startedRows(repo: Repo, names: ReadonlyMap<string, string>) {
    return this.deps.state.working
      .of(repo.fullName)
      .filter((row) => row.working_at !== null && names.has(row.persona) && !(this.offline.has(row.persona) && !this.starting.has(row.persona)))
      .sort((a, b) => a.number - b.number);
  }

  /**
   * 見回りで、オフラインの人格（プロセスがなく、claude の立て直しを待ってもいない）を覚え直す。`awaiting` は立て直しを待つ人格。
   * 変わったら、ホームのリビジョン（`working`）が変わるので、変化を知らせる。
   */
  noteOffline(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, awaiting: ReadonlySet<string>): void {
    const next = entries.flatMap(([record]) => (this.processOf(record, byJob) === null && !awaiting.has(record.id) ? [record.id] : []));
    if (next.length === this.offline.size && next.every((id) => this.offline.has(id))) return;
    this.offline.clear();
    for (const id of next) this.offline.add(id);
    this.changes.notify();
  }

  /**
   * 一覧の項目（最終活動とコンテキストの使用量を除く。状態、マージ権、session_url、address、自動復帰のフラグ、表示名、絵文字、人格の増減など）のハッシュが前の基準と変われば、一覧のリビジョンを増やす。
   * 見回りが持っている claude agents と自動復帰の対象から作る。session_url は見回りで読んだものを使い、ハートビートはプロセスがあるか接続中の人格だけ読む。
   * 変化を待っている側（コンソールへの送り出し、連絡係のお知らせ）がなければ作らず、前の基準を残す（待ち始めた後の見回りで、残った基準と比べる）。
   * 見回りの間（`rev` の後）に一覧のリビジョンを増やしていれば、ハッシュの違いでは重ねて増やさず、待っている側がなくても基準を作り直す。
   */
  async checkTickKey(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, keep: Set<string>, directory: Directory, rev: number): Promise<void> {
    if (this.changes.waiting === 0 && this.deps.state.core.personasRev === rev) return;
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => {
        const pid = this.processOf(record, byJob);
        const heartbeat = pid === null && !this.starting.has(record.id) ? NO_HEARTBEAT : await readHeartbeat(personaLogPath(this.options.logDir, record.id));
        const bridge = await directory.bridge(record);
        return [
          record.id,
          this.stateOf(record.id, pid, heartbeat),
          this.awaitingOf(record),
          this.deps.state.mergeRights.of(record.id),
          bridge,
          pid === null ? null : await this.addressFrom(pid, async () => bridge),
          keep.has(record.id),
          repo.displayName,
          repo.emoji,
          record.role,
          record.group,
          repo.group,
          record.sessionId,
          record.model ?? null,
          await profileModel(this.profile(record).dir),
        ];
      }),
    );
    const key = Bun.hash(JSON.stringify(rows));
    const changed = this.tickKey !== null && this.tickKey !== key;
    this.tickKey = key;
    if (changed && this.deps.state.core.personasRev === rev) this.deps.state.core.bumpPersonas();
  }

  /**
   * 活動のある人格を新しい順に並べて上位を選び、その後で手でオフにした人格を除く。除いた分は繰り上げない。
   * 会議のためにオンにしたセッション（`meetingQuiet`）は、オンにする前の最終活動で並べる。
   */
  async caffeinatedIds(entries: Array<[PersonaRecord, Repo]>): Promise<Set<string>> {
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => ({
        record,
        last: record.meetingQuiet && record.meetingQuiet.sessionId === record.sessionId ? record.meetingQuiet.last : await this.lastActive(record, repo),
      })),
    );
    const active = rows.flatMap(({ record, last }) => (last === null ? [] : [{ record, last }]));
    active.sort((a, b) => b.last - a.last || a.record.id.localeCompare(b.record.id));
    const top = active.slice(0, this.options.caffeinate).map(({ record }) => record);
    return new Set(top.filter((record) => !record.offByHand).map((record) => record.id));
  }

  private async summary(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, keep: Set<string>): Promise<PersonaSummary> {
    const pid = this.processOf(record, byJob);
    const [row, last, context] = await Promise.all([
      this.stableRow(record, repo, pid, await readHeartbeat(personaLogPath(this.options.logDir, record.id)), keep),
      this.lastActive(record, repo),
      this.contextUsage(record, repo),
    ]);
    return { ...row, last_active: last, context_usage: context };
  }

  /** 一覧の 1 行のうち、最終活動とコンテキストの使用量を除いたもの（見回りで、一覧のリビジョンを増やすかを比べるのにも使う）。 */
  private async stableRow(record: PersonaRecord, repo: Repo, pid: number | null, heartbeat: Heartbeat, keep: Set<string>): Promise<Omit<PersonaSummary, "last_active" | "context_usage">> {
    const bridge = await this.bridgeOf(record);
    return {
      id: record.id,
      repo: repo.name,
      repo_full: repo.fullName,
      display_name: repo.displayName,
      emoji: repo.emoji,
      role: record.role,
      group: record.group,
      repo_group: repo.group,
      workdir: tilde(repo.path, this.options.home),
      origin: record.origin,
      state: this.stateOf(record.id, pid, heartbeat),
      connection_known: heartbeat.known,
      ...this.awaitingOf(record),
      caffeinate: keep.has(record.id),
      nap_held: record.napHeld !== undefined,
      session_id: record.sessionId,
      session_url: sessionUrl(bridge),
      address: pid === null ? null : await this.addressFrom(pid, async () => bridge),
      model: record.model ?? null,
      profile_model: await profileModel(this.profile(record).dir),
      merge: this.deps.state.mergeRights.of(record.id),
    };
  }

  private stateOf(id: string, pid: number | null, heartbeat: { failures: number; lastSentAt: number | null }): PersonaState {
    const since = this.starting.get(id);
    if (since !== undefined) {
      // ひと眠りの途中は、ログのハートビートが前のセッションのものかもしれないので、終わりとみなさない（ひと眠りの終わりで待ち直す）
      if (this.napping.has(id)) return "starting";
      const reached = pid !== null && heartbeat.lastSentAt !== null && heartbeat.lastSentAt >= since;
      if (!reached && this.now() - since < STARTING_TIMEOUT) return "starting";
      // 起動が終わった（か、待ちきれなくなった）。見回りを待たずに一覧のリビジョンを増やす
      this.starting.delete(id);
      // プロセスがあれば、次の見回りを待たずにホームの対応中に出す（なければオフラインのまま隠す）
      if (pid !== null) this.offline.delete(id);
      this.deps.state.core.bumpPersonas();
    }
    if (pid === null) return "offline";
    return heartbeat.failures >= ERROR_FAILURES ? "error" : "online";
  }

  /**
   * 返事待ちか（`awaiting_reply` と `needs`）。答えを待つ質問か承認（`ask_question` で登録した `waiting` のもの。連絡は含めない）が 1 つでもあれば返事待ち。人格の状態（オフラインも）によらない。
   * `needs` は、答えを待つ質問と承認のうち一番新しい（聞き直しも含めて最後に聞いた）ものの「#q<番号>: <文>」。文は最初の行だけで、長ければ切る（`needsText`）。なければ null。
   * den.db を読めなければ返事待ちにせず、den のログに人格ごとに一度だけ残す（一覧と見回りは止めない）。
   */
  private awaitingOf(record: PersonaRecord): { awaiting_reply: boolean; needs: string | null } {
    let latest: Question | null;
    try {
      latest = this.deps.state.questions.latestWaiting(record.id);
    } catch (error) {
      if (!this.awaitingWarned.has(record.id)) {
        this.awaitingWarned.add(record.id);
        console.error(`questions: ${record.id} の答えを待つ質問を読めません（返事待ちにしません）:`, error);
      }
      return { awaiting_reply: false, needs: null };
    }
    return latest === null ? { awaiting_reply: false, needs: null } : { awaiting_reply: true, needs: `${latest.id}: ${needsText(latest.text)}` };
  }

  /**
   * 自動復帰で、claude の立て直しを待つ間なら true。前の見回りで同じバックグラウンドセッションがオンラインだったのに今プロセスがなければ、落ちたのを見た時刻から
   * `RESPAWN_WAIT` の間は待つ（立て直せば、次の見回りでそのままオンラインに見える）。過ぎても立て直さなければ false（今までどおりオンにする）。
   */
  awaitingRespawn(record: PersonaRecord): boolean {
    const job = record.jobId;
    if (!job) return false;
    const pending = this.respawning.get(record.id);
    if (pending?.jobId === job) {
      if (this.now() - pending.since < RESPAWN_WAIT) return true;
      this.respawning.delete(record.id);
      return false;
    }
    if (this.seenOnline.get(record.id) !== job) return false;
    this.respawning.set(record.id, { since: this.now(), jobId: job });
    return true;
  }

  /** この見回りでオンラインだった人格を覚え直す。オンラインに戻った人格は、立て直しを待つのをやめる。 */
  noteOnline(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): void {
    this.seenOnline.clear();
    for (const [record] of entries) {
      if (!record.jobId || this.processOf(record, byJob) === null) continue;
      this.seenOnline.set(record.id, record.jobId);
      this.respawning.delete(record.id);
    }
    const ids = new Set(entries.map(([record]) => record.id));
    for (const id of this.respawning.keys()) {
      if (!ids.has(id)) this.respawning.delete(id);
    }
  }

  /** `claude agents` の表（`agentsOf`）から引いた、人格のバックグラウンドセッション。なければ undefined。 */
  agentOf(record: PersonaRecord, byJob: Map<string, Agent>): Agent | undefined {
    return record.jobId ? byJob.get(jobKey(record.group, record.jobId)) : undefined;
  }

  /** 人格のプロセスの pid。なければ null。 */
  processOf(record: PersonaRecord, byJob: Map<string, Agent>): number | null {
    const pid = this.agentOf(record, byJob)?.pid ?? null;
    return pid !== null && this.isAlive(pid) ? pid : null;
  }

  /** 人格のプロファイルごとに `claude agents` を呼ぶ。バックグラウンドセッションの ID はプロファイルごとに別なので、プロファイルと組にして引く。 */
  async agentsOf(records: PersonaRecord[]): Promise<Map<string, Agent>> {
    const groups = [...new Set(records.map((record) => record.group))];
    const order = ++this.agentsOrder;
    const lists = await Promise.all(groups.map((group) => this.claude.agents(this.profileOfGroup(group).configDir)));
    for (const [index, group] of groups.entries()) {
      // 後から読み始めたものが先に終わっていたら、古い結果で書き換えない
      if ((this.knownAgents.get(group)?.order ?? 0) < order) this.knownAgents.set(group, { order, agents: lists[index]! });
    }
    // 自動復帰や claude の立て直しで替わったプロセスは、ロックの外で読んだとき（一覧など）に分かることがある
    this.agentsRead.emit();
    return new Map(groups.flatMap((group, index) => lists[index]!.map((agent) => [jobKey(group, agent.id), agent] as const)));
  }

  /** 最後に `agentsOf` で読んだ `claude agents`。呼び直さない。 */
  lastAgents(): Map<string, Agent> {
    return new Map([...this.knownAgents].flatMap(([group, { agents }]) => agents.map((agent) => [jobKey(group, agent.id), agent] as const)));
  }

  /** `agentsOf` と同じ。`claude agents` が失敗したプロファイルは飛ばし、`failedGroups` で返す（緊急停止と、知らないセッションの確かめ）。 */
  async reachableAgentsOf(records: PersonaRecord[]): Promise<{ byJob: Map<string, Agent>; failedGroups: Set<string | null> }> {
    const byJob = new Map<string, Agent>();
    const failedGroups = new Set<string | null>();
    await Promise.all(
      [...new Set(records.map((record) => record.group))].map(async (group) => {
        try {
          for (const agent of await this.claude.agents(this.profileOfGroup(group).configDir)) byJob.set(jobKey(group, agent.id), agent);
        } catch (error) {
          failedGroups.add(group);
          console.error(`claude: ${groupLabel(group)} の claude agents が失敗しました:`, error);
        }
      }),
    );
    return { byJob, failedGroups };
  }

  profile(record: PersonaRecord): Profile {
    return this.profileOfGroup(record.group);
  }

  profileOfGroup(group: string | null): Profile {
    return profileOf(this.options.claudeDir, this.options.claudeConfig, group);
  }

  /** 人格のセッション `sessionId` のトランスクリプト。 */
  transcriptOf(record: PersonaRecord, repo: Repo, sessionId: string): string {
    return transcriptPath(this.profile(record).dir, repo.path, sessionId);
  }

  /** 人格のバックグラウンドセッションの、Remote Control のセッション（`session_…`）。なければ null。 */
  async bridgeOf(record: PersonaRecord): Promise<string | null> {
    return record.jobId ? this.readBridgeId(record.jobId, this.profile(record).dir) : null;
  }

  /** 今のセッションの最終活動。セッションがないか読めなければ null。 */
  async lastActive(record: PersonaRecord, repo: Repo): Promise<number | null> {
    return record.sessionId ? readLastActive(this.transcriptOf(record, repo, record.sessionId)) : null;
  }

  /** 今のセッションのコンテキストの使用量。トランスクリプトの大きさと更新時刻が前に読んだときと同じなら、読み直さない。 */
  async contextUsage(record: PersonaRecord, repo: Repo): Promise<PersonaSummary["context_usage"]> {
    if (!record.sessionId) return null;
    const path = this.transcriptOf(record, repo, record.sessionId);
    const found = await fileStamp(path);
    if (found === null) return null;
    const stamp = `${found.size}:${found.mtime}`;
    let held = this.contextCache.get(record.id);
    if (held?.path !== path || held.stamp !== stamp) {
      held = { path, stamp, tokens: await readContextTokens(path) };
      this.contextCache.set(record.id, held);
    }
    return held.tokens === null ? null : { tokens: held.tokens, ratio: held.tokens / this.options.contextLimit };
  }

  /** 宛先や送り主のアドレスを、den が知っている人格の名前、なければ受けたメッセージで覚えた送り主の名前に直す。 */
  directory(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): Directory {
    const { peers } = this.deps.state;
    const people = entries.map(([record, repo]) => ({ record, name: sessionName(repo, record.role) }));
    const bridges = new Map<string, Promise<string | null>>();
    const bridgeOf = (record: PersonaRecord) => {
      if (!record.jobId) return Promise.resolve(null);
      const key = jobKey(record.group, record.jobId);
      if (!bridges.has(key)) bridges.set(key, this.bridgeOf(record));
      return bridges.get(key)!;
    };
    // アドレスを den の人格と突き合わせる
    const atAddress = async (to: string): Promise<{ record: PersonaRecord; name: string } | null> => {
      const address = addressOf(to);
      if (address === null) return null;
      for (const person of people) {
        if (address.kind === "uds" && address.pid !== null && this.processOf(person.record, byJob) === address.pid) return person;
        if (address.kind === "bridge" && (await bridgeOf(person.record)) === address.session) return person;
      }
      return null;
    };
    const resolve = async (raw: string): Promise<string | null> => {
      const to = stripRef(raw);
      if (addressOf(to) === null) return to;
      // den の人格でなければ、受けたメッセージで覚えた送り主の名前
      return (await atAddress(to))?.name ?? peers.nameOf(to);
    };
    const persona = async (raw: string): Promise<string | null> => {
      const to = stripRef(raw.trim());
      const hit = await atAddress(to);
      if (hit) return hit.record.id;
      // 名前（アドレスなら、受けたメッセージで覚えた送り主の名前）を、den の人格の名前と比べる
      const name = addressOf(to) === null ? to : peers.nameOf(to);
      return name === null ? null : (people.find((person) => person.name === name)?.record.id ?? null);
    };
    const find = async (text: string): Promise<string | null> => {
      const byLength = [...people].sort((a, b) => b.name.length - a.name.length);
      const named = byLength.find(({ name }) => text.includes(name));
      if (named) return named.name;
      for (const address of addressesIn(text)) {
        const name = await resolve(address);
        if (name !== null) return name;
      }
      return /#\d+ - /.exec(text)?.[0] ?? null; // issue の担当（名前が `#<番号> - ` で始まる）
    };
    return { resolve, find, persona, bridge: bridgeOf };
  }

  /** 人格の起動を待ち始める。変化を待っているコンソールがあれば、起動の終わりを `STARTING_CHECK` ごとに確かめる。 */
  markStarting(id: string): void {
    this.starting.set(id, this.now());
    this.watchStarting();
  }

  /**
   * 接続中の人格がいて、変化を待っているコンソールがあるあいだ、`STARTING_CHECK` ごとに接続中の人格の状態を確かめる（起動を待つ処理）。
   * 接続したと分かれば `stateOf` が一覧のリビジョンを増やす。起動の終わりを次の見回りまで待たせない。
   */
  watchStarting(): void {
    if (this.startingTimer || this.starting.size === 0) return;
    this.startingTimer = setInterval(() => {
      if (this.starting.size === 0 || this.changes.waiting === 0) {
        clearInterval(this.startingTimer!);
        this.startingTimer = null;
        return;
      }
      if (this.startingCheck) return;
      this.startingCheck = true;
      this.checkStarting()
        .catch((error) => console.error("personas:", error))
        .finally(() => {
          this.startingCheck = false;
        });
    }, STARTING_CHECK);
    this.startingTimer.unref?.();
  }

  /** 接続中の人格の状態を読む。読むだけで、変われば `stateOf` が一覧のリビジョンを増やす。 */
  private async checkStarting(): Promise<void> {
    // ひと眠りの途中の人格は、終わるまで起動の終わりとみなさないので見ない
    const records = [...this.starting.keys()].flatMap((id) => {
      const record = this.napping.has(id) ? undefined : this.store.get(id);
      return record ? [record] : [];
    });
    if (records.length === 0) return;
    // ハートビートのファイルだけを先に読み、起動の終わりらしい（起動の後にハートビートがある、か待ちきれない）人格がいるときだけ claude agents で確かめる
    const heartbeats = await Promise.all(records.map((record) => readHeartbeat(personaLogPath(this.options.logDir, record.id))));
    const likely = records.flatMap((record, index) => {
      const since = this.starting.get(record.id);
      if (since === undefined) return [];
      const sent = heartbeats[index]!.lastSentAt;
      return (sent !== null && sent >= since) || this.now() - since >= STARTING_TIMEOUT ? [[record, heartbeats[index]!] as const] : [];
    });
    if (likely.length === 0) return;
    const byJob = await this.agentsOf(likely.map(([record]) => record));
    for (const [record, heartbeat] of likely) {
      if (this.starting.has(record.id)) this.stateOf(record.id, this.processOf(record, byJob), heartbeat);
    }
  }

  /** 人格のプロセスと状態。プロセスがなければ、ハートビートを読まずに `offline`。 */
  async liveState(record: PersonaRecord, byJob: Map<string, Agent>): Promise<{ pid: number | null; state: PersonaState }> {
    const pid = this.processOf(record, byJob);
    if (pid === null) return { pid, state: this.stateOf(record.id, null, NO_HEARTBEAT) };
    return { pid, state: this.stateOf(record.id, pid, await readHeartbeat(personaLogPath(this.options.logDir, record.id))) };
  }

  /** 人格のセッションのアドレス。プロセスのソケットがあれば `uds:<パス>`、なければ Remote Control のセッション（`bridge:session_…`）、どちらもなければ null。 */
  async noticeAddress(record: PersonaRecord, pid: number): Promise<string | null> {
    return this.addressFrom(pid, () => this.bridgeOf(record));
  }

  /** `noticeAddress` の内容。`bridge` はソケットがないときだけ読む。 */
  private async addressFrom(pid: number, bridge: () => Promise<string | null>): Promise<string | null> {
    const socket = await this.messagingSocket(pid);
    if (socket !== null) return `uds:${socket}`;
    const session = await bridge();
    return session === null ? null : `bridge:${session}`;
  }
}

/** `claude agents` の表の鍵。バックグラウンドセッションの ID はプロファイルごとに別なので、組にする。 */
function jobKey(group: string | null, job: string): string {
  return `${group ?? ""}/${job}`;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `cse_xxx` は Web の URL では `session_xxx` になる。 */
async function readBridgeId(job: string, claudeDir: string): Promise<string | null> {
  const file = Bun.file(`${claudeDir}/jobs/${job}/state.json`);
  if (!(await file.exists())) return null;
  try {
    const state = (await file.json()) as { bridgeSessionId?: unknown };
    return typeof state.bridgeSessionId === "string" ? state.bridgeSessionId.replace(/^cse_/, "session_") : null;
  } catch {
    return null;
  }
}

/** Claude Code のセッションがメッセージを受けるソケット（`$XDG_RUNTIME_DIR/cc-socks/<pid>.sock`）。なければ null。 */
async function messagingSocket(pid: number): Promise<string | null> {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime) return null;
  const path = `${runtime}/cc-socks/${pid}.sock`;
  try {
    return (await stat(path)).isSocket() ? path : null;
  } catch {
    return null;
  }
}
