// 人格のトランスクリプト（とサブエージェントの記録）の追記分を読み、検出したものを記録にして、読み取り位置と一緒に den.db に書く。
// ロック、どの人格をいつ読むか、読んだ結果を受けてすること（お知らせ、コンソールへの知らせ）は `TranscriptDesk` が、GitHub への問い合わせ直しは `GithubDesk` が受け持つ。

import type { Analyzer, TalkOutcome, TalkSkip } from "./analyze.ts";
import { createdPull, type IssueCreators, PULL_CREATE_RULE, type PullCreators } from "../state/creators.ts";
import { type EventDetail, type EventKind, type Events, type NewEvent, SUBAGENT_RETURNED_TEXT } from "../state/events.ts";
import type { Findings } from "../state/findings.ts";
import { type GitOp, messageTargets } from "./github.ts";
import { readAppendedBytes } from "./logs.ts";
import type { Peers } from "../state/peers.ts";
import { type Repo, sessionName, workRepo } from "../config/repos.ts";
import { partSpan, renderMatch, type RuleContext, type RulePart } from "../filter/rules.ts";
import type { PersonaRecord, SubagentMark, TranscriptMark } from "../state/store.ts";
import { fileStamp, subagentFiles, subagentMeta, subagentMetaStamp } from "./subagents.ts";
import { isSupport } from "../config/support.ts";
import { errorHead, issueOfName, refused, restOf, type RowMeta, stripRef, TALK_TAIL, type TalkItem, type TalkRest, type ToolInput } from "./talk.ts";
import { denEvent, foundText, reviewEvent, useEvent } from "./uses.ts";

/** 宛先や送り主を人格の名前に直せなかったとき。 */
const OTHER_SESSION = "ほかのセッション";
/** 人格どうしのメッセージの記録の文の後ろ。相手の名前に続ける。 */
const { received: RECEIVED, sent: SENT, refused: REFUSED, undelivered: UNDELIVERED } = TALK_TAIL;
/** 見回りでトランスクリプトを読めない失敗のログを、同じ失敗が続くあいだに出し直す間隔。 */
export const READ_FAILURE_LOG = 10 * 60_000;
/** 見回りで問い合わせ直すとき、コマンドの結果の時刻よりこれだけ前から後にフックが頼んでいれば重ねない。結果の行はフックの後に書かれることがある。 */
export const REFRESH_MARGIN = 60_000;
/**
 * 人格の書き換えを `list_work` の `rereads` に載せる間。過ぎたら外す（開いている本文は、その前に引き直している）。
 * 記録した書き換え（ツールの呼び出しの id）もこの間だけ覚え、トランスクリプトのこれより古い書き換えは記録しない。
 */
export const REREAD_SHOWN_MS = 10 * 60_000;
/** 人格の記録に追記がないときの、読まなかった解析の結果（サブエージェントの記録だけを読む）。 */
const IDLE_OUTCOME: TalkOutcome = { items: [], compactions: 0, skipped: [], done: true, next: 0, slow: [], skip: [], rules: {}, uses: {}, tools: {}, refreshes: {} };
/** ツールとスキルの一覧を作ってから、見つけた名前を記録にしない長さ。den が追っている人格の、ふだんのツールを検出して一覧に入れる間。 */
export const TOOLS_QUIET_MS = 24 * 60 * 60_000;

/** 宛先や送り主を、den が知っている人格に直す（`PersonaDesk.directory` が作る）。 */
export type Directory = {
  /** 宛先や送り主（名前かアドレス）を名前に直す。アドレスを直せなければ null。 */
  resolve: (to: string) => Promise<string | null>;
  /** お知らせの文章から、宛先の名前を探す。 */
  find: (text: string) => Promise<string | null>;
  /** 宛先や送り主（名前かアドレス）を、den の人格の id に直す。アドレスは den の人格と突き合わせ、なければ覚えた送り主の名前で比べる。den の外の相手なら null。 */
  persona: (to: string) => Promise<string | null>;
  /** 人格のバックグラウンドセッションの bridge のセッション（`session_url` の元）。見回りの間は 1 回だけ読む。 */
  bridge: (record: PersonaRecord) => Promise<string | null>;
};

export type TranscriptReaderDeps = {
  events: Events;
  creators: IssueCreators;
  pullCreators: PullCreators;
  findings: Findings;
  peers: Peers;
  analyzer: Analyzer;
  now: () => number;
  /** den を起動した時刻。 */
  startedAt: number;
  /** URL から、持っている issue と PR のタイトルを引く関数を作る。 */
  titleLookup: () => (url: string) => string | null;
  /** 人格の id から人格とリポジトリを引く。なければ投げる。 */
  resolve: (id: string) => Promise<[PersonaRecord, Repo]>;
  /** 人格が本文かタイトルを書き換えた issue か PR を見つけた。`call` はツールの呼び出しの id。 */
  noteRewrite: (repo: Repo, number: number, call: string) => void;
  /** `owner/repo` のリポジトリの指摘の見え方が変わった。 */
  bumpFindingsOf: (repoFull: string, repos: readonly Repo[]) => void;
};

/**
 * 読む人格と、記録にするときに引くもの。`path` は人格のトランスクリプト、`repos` は `repos.json` の全リポジトリ（ほかのリポジトリへの操作に短縮名を付けるのに使う）。
 * issue と PR を変えうるコマンド（`gh pr …`・`git push` など）の結果が届いたか、PR（URL か `#<番号>`）のあるメッセージを受けたら、
 * 問い合わせ直すリポジトリと、きっかけ（コマンドの結果か、受けたメッセージ）の時刻 `at` を `refresh` に渡す。
 */
export type TranscriptSource = {
  record: PersonaRecord;
  repo: Repo;
  path: string;
  directory: Directory;
  repos: Repo[];
  refresh: (repo: Repo, at: number) => void;
};

/**
 * 1 回の読み取りの結果。`more` は読み残しがあって続けて読めるか。`written` は den.db に書いたもの（変わりがなく、書かなければ null）。
 * `created` は人格が issue を立てたリポジトリ（`owner/repo` の小文字）、`pendingRepos` は番号の分からない issue の作成のリポジトリ、`changed` は記録か一覧が増えたか。
 */
export type TranscriptRead = {
  more: boolean;
  written: { next: TranscriptMark; found: NewEvent[]; created: Set<string>; pendingRepos: Set<string>; changed: boolean } | null;
};

type ItemOf<K extends TalkItem["kind"]> = Extract<TalkItem, { kind: K }>;
type Appended = NonNullable<Awaited<ReturnType<typeof readAppendedBytes>>>;
/** 結果を待っている `gh pr edit` の表。人格の記録とサブエージェントの記録で別に持つ。 */
type PendingCommands = Record<string, GitOp[]>;
type Pending = Pick<TranscriptMark, "sends" | "commands">;

export class TranscriptReader {
  /** ツールとスキルの一覧を作った時刻（den.db の `tools_state`）。トランスクリプトの読み取りで一度読んだら（なければ書いたら）覚えておく。 */
  private toolsCreated: number | null = null;
  /** 読めないサブエージェントの記録のディレクトリ（ディレクトリと code）ごとの、最後にログに残した時刻。 */
  private readonly subagentDirLogs = new Map<string, number>();

  constructor(private readonly deps: TranscriptReaderDeps) {}

  /**
   * オンラインの人格のトランスクリプトの追記分を読み、圧縮回数と、人格どうしのメッセージ・権限の判断でブロックされた操作・GitHub への操作・権限を越えるコマンド・ツールやスキルの使用（Web の閲覧も）の記録を足す。
   * 読んだ位置は、検出した記録と 1 つのトランザクションで den.db に書くので、起動し直しても続きから読み、記録を重ねない。初めて読む人格は、圧縮回数だけ数えて、過去のやりとりは記録にしない。
   * 1 回に読むのは追記分の頭の一定の量（`readAppendedBytes`）まで。`until`（`performance.now()`）を過ぎたら、読んだ行の所までにする。
   */
  async readTranscript(source: TranscriptSource, until: number): Promise<TranscriptRead> {
    const { record, path } = source;
    const nothing = { more: false, written: null };
    if (!record.sessionId) return nothing;
    const before = record.transcript;
    // セッションが替わったら頭から読む
    const mark = before?.sessionId === record.sessionId ? before : freshMark(record.sessionId);
    const read = await readAppendedBytes(path, mark.offset);
    if (!read) return nothing;
    const start = startOf(before, mark, read, this.deps.now());
    const pending: Pending = start.quiet ? { sends: {}, commands: {} } : { sends: { ...mark.sends }, commands: { ...mark.commands } };
    const parsed = start.idle ? IDLE_OUTCOME : await this.parse(read, start, pending, until);
    for (const skip of parsed.skipped) console.error(`talk: ${record.id} のトランスクリプトの ${read.start + skip.at} バイト目の行を${skipText(skip)}`);
    const collected = new Collector(this.deps, source, pending.sends);
    for (const item of parsed.items) await collected.handle(item, start.quiet, pending.commands);
    // サブエージェントの記録。人格の記録を読み終えたときだけ読む（人格の記録の読み残しを先に読む）
    // 人格の記録を初めて読んだ時刻（since）より前のサブエージェントの行は記録にしない
    const subagents = parsed.done && !read.more ? await this.readSubagents(source, start.subMarks, start.since, until, collected) : null;
    // 人格の記録にもサブエージェントの記録にも変わりがなければ書かない。サブエージェントの読み残しがあれば、続けて読ませる
    // 覚えていなかった初めて読んだ時刻は、今の読み取りで書く（次の見回りで時刻が動かないように）
    if (start.idle && !subagents?.changed && mark.subagentsSince !== undefined) return { more: subagents?.more === true, written: null };
    const next = nextMark(start, read, parsed, pending, subagents === null ? start.subMarks : subagents.marks);
    const written = this.write(source, collected, next, start.quiet);
    return { more: (parsed.done && read.more) || subagents?.more === true, written };
  }

  /**
   * 人格の記録の追記分を解析する。解析は Worker で走らせる。時間のかかる行・例外の行は飛ばして読み進める。`until` を過ぎたら今の行の後で止め、続きは次の見回りで読む。
   * 結果を待っているツールの呼び出しは、途中で止めた記録にしない読み取りの続きでも引き継ぐ。
   */
  private parse(read: Appended, { mark, fresh }: Start, pending: Pending, until: number): Promise<TalkOutcome> {
    // 前に解析を打ち切った、まだ読んでいない行。本文の頭からの位置にする
    const relative = (lines: number[] | undefined) => (fresh ? [] : (lines ?? []).filter((at) => at >= read.start).map((at) => at - read.start));
    return this.deps.analyzer.talk(
      read.bytes,
      {
        sends: new Set(Object.keys(pending.sends)),
        commands: pending.commands,
        rules: fresh ? {} : mark.rules,
        uses: fresh ? {} : mark.uses,
        tools: fresh ? {} : mark.tools,
        refreshes: fresh ? {} : mark.refreshes,
      },
      { until, slow: relative(mark.slow), skip: relative(mark.skip) },
    );
  }

  /**
   * 記録と読み取り位置を 1 つのトランザクションで書く。書けなければ記録も変えず、次の見回りで読み直す。
   * 人格が立てた issue、ツールとスキルの一覧、一覧になかった名前の全体の記録も、同じトランザクションで書く。
   */
  private write({ record, repo }: TranscriptSource, { found, pendingRepos, pullCreates, named }: Collector, next: TranscriptMark, quiet: boolean): TranscriptRead["written"] {
    const { events, creators, pullCreators } = this.deps;
    // サブエージェントの記録は、頼んだ人格の記録と時刻の順に混ぜる（同じ時刻なら検出した順）。サブエージェントの記録がなければ検出した順のまま
    if (found.some((event) => event.agent !== undefined)) found.sort((a, b) => a.at - b.at);
    // github の記録のタイトルは書く直前に引く。引いてから書くまでの間に待ちを挟まないので、その間に問い合わせが終わって書き足しを取りこぼすことはない
    const titleOf = this.deps.titleLookup();
    for (const event of found) {
      const title = event.kind === "github" && event.url ? titleOf(event.url) : null;
      if (title !== null) event.title = title;
    }
    let created = new Set<string>();
    let tools = { created: this.toolsCreated, changed: false };
    events.database.transaction(() => {
      events.addFromTranscript(record.id, found, next);
      if (named.size > 0) tools = this.writeTools([...named.values()], sessionName(repo, record.role), record.sessionId, quiet);
      created = creators.record(record.id, found, (event) => pendingRepos.get(event) ?? null);
      // 人格のリポジトリに出した PR は、キューに入れるかを後で決める（claimCreatedPulls）
      for (const event of isSupport(repo) ? [] : found) {
        const pull = pullCreates.has(event) && event.url ? createdPull(event.url) : null;
        if (pull && pull.repo === repo.fullName.toLowerCase()) pullCreators.hold(record.id, pull, event.at);
      }
    })();
    // 書けたら、一覧を作った時刻を覚えておく
    this.toolsCreated = tools.created;
    return { next, found, created, pendingRepos: new Set(pendingRepos.values()), changed: found.length > 0 || tools.changed };
  }

  /**
   * 使ったツールとスキルの名前を一覧に入れ、一覧になかった名前を全体の記録に残す（`write` のトランザクションの中で呼ぶ）。`who` は使った人格の名前。
   * 初めて読む人格の過去の分（`quiet`）と、一覧を作ってから 1 日の間（時刻の分からないものも）の名前は、一覧に入れるだけで記録にしない。
   * 返すのは、一覧を作った時刻と、全体の記録を足したか。
   */
  private writeTools(uses: Array<ItemOf<"named">>, who: string, sessionId: string | null, quiet: boolean): { created: number; changed: boolean } {
    const { events } = this.deps;
    const now = this.deps.now();
    // 一覧は、初めて名前を見つけたときに作る。作った時刻を今にし、全体の記録に収集し始めたことを残す
    let created = this.toolsCreated ?? events.toolsState()?.created_at ?? null;
    const started = created === null;
    if (created === null) {
      created = events.putToolsCreatedAt(now);
      events.addShared(null, { at: now, kind: "tool", text: "ツールとスキルを収集し始めた（1 日は、見つけても記録しない）", tags: ["tool"], url: null });
    }
    const quietUntil = created + TOOLS_QUIET_MS;
    const added = new Set(events.addTools(uses.map((use) => use.name), now));
    const discovered = uses.filter((use) => added.has(use.name) && !quiet && use.at !== null && use.at >= quietUntil);
    for (const use of discovered) {
      events.addShared(null, { at: now, kind: "tool", text: `${foundText(use.name)}（${who}）`, tags: ["tool"], url: null, session_id: use.meta.session_id ?? sessionId ?? undefined, tool_use_id: use.id });
    }
    return { created, changed: started || discovered.length > 0 };
  }

  /**
   * 人格のセッションのサブエージェントの記録（`subagents.ts`）の追記分を読み、検出したものを `collected` に渡して頼んだ人格の記録にする（#811）。
   * 検出するのは、権限の判断でブロックされた操作・コマンドフィルター・ツールとスキルの使用（Web の閲覧も）。人格どうしのメッセージは検出しない。
   * 記録には `agentDetail` で、どのサブエージェントか（id、スキルの名前か種類、頼んだときの説明）を足す。
   * 返し終えた発言（`message.id` ごと）ごとに、その文か `SubagentHandback` の `message` を元に結果の要約の記録を 1 件足す（要約は `messages.ts` が後から書く）。
   * 初めて見るサブエージェントは頭から読む。`since`（人格の記録を初めて読んだ時刻。0 ならなし）より前の行（ツールの使用は呼び出しの行）は記録にせず、結果の要約の記録も出さない。
   * 記録と meta.json は、大きさと更新時刻が前と同じなら開かない。
   * `marks` は新しい読み取り位置（なくなった記録の位置は外す）、`changed` は位置が変わったか、`more` は時間や 1 回に読む量で止めて読み残しがあるか。
   */
  private async readSubagents(
    { record, path: transcript }: TranscriptSource,
    before: Readonly<Record<string, SubagentMark>> | undefined,
    since: number,
    until: number,
    collected: Collector,
  ): Promise<{ marks: Record<string, SubagentMark>; changed: boolean; more: boolean }> {
    const kept = { ...(before ?? {}) };
    const outOfTime = () => performance.now() > until;
    // 初めて読んだ時刻より前の行か（時刻のない行も前とみなす）
    const past = (at: number | null | undefined) => since > 0 && (at === null || at === undefined || at < since);
    // 時間を使い切っていたら、探すのも次の見回りに回す
    if (outOfTime()) return { marks: kept, changed: false, more: true };
    const listed = await subagentFiles(transcript, undefined, (dir, code) => this.logSubagentDir(dir, code));
    // 一覧を読めなければ、位置はそのまま（なくなった記録と取り違えて、次に頭から読み直さない）
    if (listed === null) return { marks: kept, changed: false, more: false };
    const { files, truncated, failed } = listed;
    const marks: Record<string, SubagentMark> = {};
    const listedKeys = new Set(files.map((file) => file.key));
    // 上限で一覧から外れた記録と、読めなかったディレクトリの下の記録の位置は残す。なくなった記録の位置は外す
    const shielded = (key: string) => truncated || failed.some((prefix) => key.startsWith(prefix));
    let changed = false;
    for (const [key, mark] of Object.entries(kept)) {
      if (listedKeys.has(key)) continue;
      if (shielded(key)) marks[key] = mark;
      else changed = true;
    }
    let more = false;
    for (const file of files) {
      const prev = before?.[file.key];
      // 時間を使い切ったら、残りは次の見回りで読む（後で読んでも、初めて読んだ時刻で過去の分を決める）
      if (outOfTime()) {
        if (prev) marks[file.key] = prev;
        more = true;
        continue;
      }
      // 記録の大きさと更新時刻が前と同じなら開かない（記録が止まっている）
      const stamp = await fileStamp(file.path);
      if (stamp === null) {
        if (prev) marks[file.key] = prev;
        continue;
      }
      const unchanged = prev !== undefined && prev.size === stamp.size && prev.mtime === stamp.mtime;
      const read = unchanged ? null : await readAppendedBytes(file.path, prev?.offset ?? 0);
      if (!unchanged && !read) {
        if (prev) marks[file.key] = prev;
        continue;
      }
      // 作り直された記録は頭から読み、結果を待つものは捨てる
      const base = prev && !read?.reset ? prev : undefined;
      // meta.json（と forked-skill.json）は、更新時刻が前と同じなら読み直さない
      const metaStamp = await subagentMetaStamp(file);
      const meta = base?.meta && base.meta.stamp === metaStamp ? base.meta : { stamp: metaStamp, ...(await subagentMeta(file)) };
      const detail: EventDetail = {
        agent: file.id,
        ...(meta.name !== null ? { agent_name: meta.name } : {}),
        ...(meta.description !== null ? { agent_description: meta.description } : {}),
      };
      const commands: PendingCommands = { ...(base?.commands ?? {}) };
      // 今の発言（message.id ごと）。返し終えた発言の文か handback の message が読めたら、結果の要約の記録を 1 件出す
      let current = base?.last ? { ...base.last } : undefined;
      const give = (said: NonNullable<SubagentMark["last"]>, text: string) => {
        said.returned = true;
        said.text = null; // 出したら本文は捨てる
        // 初めて読んだ時刻より前の発言なら、出したことにだけする
        if (past(said.at)) return;
        // 要約は messages.ts が後から summary に書く。本文（body）は要約の元の、伏せた発言
        collected.found.push({
          kind: "tool",
          text: SUBAGENT_RETURNED_TEXT,
          tags: ["claude"],
          at: said.at ?? this.deps.now(),
          url: null,
          ...(record.sessionId ? { session_id: record.sessionId } : {}),
          ...detail,
          body: text,
        });
      };
      let offset = base?.offset ?? 0;
      let rest: TalkRest = { rules: base?.rules ?? {}, uses: base?.uses ?? {}, tools: base?.tools ?? {}, refreshes: base?.refreshes ?? {} };
      let done = true;
      let slow = base?.slow ?? [];
      let skip = base?.skip ?? [];
      if (read !== null && (read.reset || read.offset !== offset)) {
        // 前に解析を打ち切った、まだ読んでいない行。本文の頭からの位置にする
        const relative = (lines: number[]) => lines.filter((at) => at >= read.start).map((at) => at - read.start);
        const parsed = await this.deps.analyzer.talk(read.bytes, { commands, ...rest }, { until, sidechain: true, slow: relative(slow), skip: relative(skip) });
        for (const skip of parsed.skipped) console.error(`talk: ${record.id} のサブエージェント ${file.id} の記録の ${read.start + skip.at} バイト目の行を${skipText(skip)}`);
        collected.agentDetail = detail;
        for (const item of parsed.items) {
          if (item.kind === "said") {
            // 発言（伏せて切ったもの）は message.id ごとに覚える。新しい発言の行が来たら前の発言の文は使わない
            // （返し終えた発言に文も handback もなければ、結果の要約の記録は出さない）
            // message.id のない行は、結果の要約の記録を出した後の行から新しい発言とみなす
            if (current && (current.id !== item.id || (item.id === null && current.returned))) current = undefined;
            current ??= { at: item.at, id: item.id, text: null, final: false, returned: false };
            if (item.at !== null) current.at = item.at;
            if (item.text !== null && !current.returned) current.text = item.text;
            if (item.final) current.final = true;
            // 返し終えた発言の文か handback の message が読めたら出す。thinking だけの行では出さず、文の行を待つ
            if (current.final && !current.returned && current.text !== null) give(current, current.text);
            continue;
          }
          // 人格どうしのメッセージは検出しない
          if (item.kind === "send" || item.kind === "result" || item.kind === "received" || item.kind === "notice") continue;
          // 初めて読んだ時刻より前の行は記録にしない。ツールの使用は、結果が後から届いても呼び出しの時刻で決める
          const happened = "tool" in item && item.tool?.at !== undefined ? item.tool.at : item.at;
          await collected.handle(item, past(happened), commands);
        }
        collected.agentDetail = {};
        offset = parsed.done ? read.offset : read.start + parsed.next;
        rest = restOf(parsed);
        slow = parsed.slow.map((at) => read.start + at);
        skip = parsed.skip.map((at) => read.start + at);
        done = parsed.done && !read.more;
        if (!done) more = true;
      }
      const next: SubagentMark = {
        offset,
        rules: rest.rules,
        uses: rest.uses,
        tools: rest.tools,
        refreshes: rest.refreshes,
        commands,
        // 読み残しがあれば、大きさと更新時刻を覚えない（次の見回りで続きを読む）
        ...(done ? { size: stamp.size, mtime: stamp.mtime } : {}),
        meta,
        ...(current ? { last: current } : {}),
        ...(slow.length ? { slow } : {}),
        ...(skip.length ? { skip } : {}),
      };
      marks[file.key] = next;
      if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) changed = true;
    }
    return { marks, changed, more };
  }

  /** 読めないサブエージェントの記録のディレクトリを den のログに残す。ディレクトリと code ごとに、読めない記録のログと同じ間隔を空ける。 */
  private logSubagentDir(dir: string, code: string): void {
    const key = `${dir}\n${code}`;
    const logged = this.subagentDirLogs.get(key);
    if (logged !== undefined && Date.now() - logged < READ_FAILURE_LOG) return;
    console.error(`talk: サブエージェントの記録のディレクトリ ${dir} を読めません（${code}）。中の記録の位置はそのまま残します`);
    this.subagentDirLogs.set(key, Date.now());
  }
}

/** 1 回の読み取りで検出したものを記録にしてためる。読み取り位置と一緒に、最後にまとめて書く（`TranscriptReader.write`）。 */
class Collector {
  readonly found: NewEvent[] = [];
  /** URL のない issue の作成の記録の `{repo_full}`。 */
  readonly pendingRepos = new Map<NewEvent, string>();
  /** PR の作成の記録（ルールの継いだ元が `pr-create` のもの）。 */
  readonly pullCreates = new Set<NewEvent>();
  /** 使ったツールとスキルの名前（見つけた順）と、名前ごとに一番新しい時刻の呼び出し。 */
  readonly named = new Map<string, ItemOf<"named">>();
  /** サブエージェントの記録に足す、どのサブエージェントかのフィールド。人格自身の記録では空。 */
  agentDetail: EventDetail = {};

  /** `sends` は結果を待っている `SendMessage`（書き換える）。 */
  constructor(
    private readonly deps: TranscriptReaderDeps,
    private readonly source: TranscriptSource,
    private readonly sends: TranscriptMark["sends"],
  ) {}

  /** 検出したもの 1 つを記録にする。`silent` なら記録にしない（名前は検出して一覧に入れる）。`commands` は書き換える。 */
  async handle(item: TalkItem, silent: boolean, commands: PendingCommands): Promise<void> {
    // 送り主のアドレスと名前の対応は、過去のやりとりからも覚える
    if (item.kind === "received" && item.address !== null && item.from) this.deps.peers.learn(item.address, item.from);
    // 使ったツールとスキルの名前は、過去のやりとりからも検出して一覧に入れる
    if (item.kind === "named") return this.name(item);
    // サブエージェントの発言は、読み取り位置に残して結果の要約の元にする（readSubagents）
    if (silent || item.kind === "said") return;
    const at = item.at ?? this.deps.now();
    switch (item.kind) {
      case "send":
        this.sends[item.id] = {
          to: item.to,
          ...(item.summary !== null ? { summary: item.summary } : {}),
          ...(item.message ? { hash: item.message.hash, body: item.message.body } : {}),
        };
        return;
      case "received":
        return this.received(item, at);
      case "result":
        return this.sent(item, at);
      case "blocked":
        return this.add("blocked", item.text, ["claude", "alert"], at, null, {
          ...this.common(item.meta, item.id),
          ...toolDetail(item.tool, item.failed),
          ...(item.detail.reasonCode !== null ? { reason_code: item.detail.reasonCode } : {}),
          ...(item.detail.category !== null ? { category: item.detail.category } : {}),
          ...(item.detail.reason !== null ? { reason: item.detail.reason } : {}),
        });
      case "command":
        commands[item.id] = item.ops;
        return;
      case "github":
        delete commands[item.id];
        return this.rewrote(item);
      case "rules":
        return this.matched(item, at);
      case "refresh":
        return this.refresh(item.targets, item.meta.cwd, at);
      case "used":
        return this.used(item, at);
      case "notice": {
        const { directory } = this.source;
        const name = await directory.find(item.text);
        const peer = name === null ? null : await directory.persona(name);
        this.add("talk", talkText(name, refused(item.text) ? REFUSED : UNDELIVERED), ["talk", "alert"], at, null, {
          ...this.common(item.meta),
          ...talkDetail("sent", peer, null, name),
        });
      }
    }
  }

  private add(kind: EventKind, text: string, tags: readonly string[], at: number, url: string | null, detail: EventDetail): void {
    this.found.push({ kind, text, tags: [...tags], at, url, ...detail, ...this.agentDetail });
  }

  /** 共通のフィールド。記録にセッションがなければ、読んでいるトランスクリプトのセッション。 */
  private common(meta: RowMeta, toolUseId: string | null = null): EventDetail {
    return {
      ...meta,
      session_id: meta.session_id ?? this.source.record.sessionId ?? undefined,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    };
  }

  /** 見つけた問い合わせ直す先を、きっかけの時刻 `at` を添えて頼む。重ねるかは `GithubDesk.pollRefreshes` が決める。 */
  private refresh(targets: ReturnType<typeof messageTargets>, cwd: string | null | undefined, at: number): void {
    for (const target of targets) {
      const found = workRepo(target, cwd, this.source.record, this.source.repos);
      if (found) this.source.refresh(found, at);
    }
  }

  private name(item: ItemOf<"named">): void {
    const key = JSON.stringify([item.name.kind, item.name.server, item.name.name]);
    const before = this.named.get(key);
    if (!before || (item.at !== null && (before.at === null || item.at > before.at))) this.named.set(key, item);
  }

  /** ほかのセッションから受けたメッセージ。 */
  private async received(item: ItemOf<"received">, at: number): Promise<void> {
    const { directory } = this.source;
    const from = item.from || item.address;
    const name = from ? await directory.resolve(from) : null;
    // 相手の人格は origin.from で引き、なければ origin.name で引く
    const peer = (item.peerAddress !== null ? await directory.persona(item.peerAddress) : null) ?? (item.from ? await directory.persona(item.from) : null);
    this.add("talk", talkText(name, RECEIVED), ["talk"], at, null, {
      ...this.common(item.meta),
      ...talkDetail("received", peer, item.peerAddress, name ?? (item.from || null)),
      ...(item.message ? { msg_hash: item.message.hash, body: item.message.body } : {}),
    });
    // 本文に PR（URL か `#<番号>`）があれば問い合わせ直す。担当のセッションには den のフックがないので、PR を出した通知でコンソールに早く出す
    this.refresh(item.message ? messageTargets(item.message.body) : [], null, at);
  }

  /** ほかのセッションに送ったメッセージの結果。 */
  private async sent(item: ItemOf<"result">, at: number): Promise<void> {
    const { directory } = this.source;
    const send = this.sends[item.id];
    delete this.sends[item.id];
    const name = send === undefined ? null : await directory.resolve(send.to);
    const detail: EventDetail = {
      ...this.common(item.meta, item.id),
      ...(send ? talkDetail("sent", await directory.persona(send.to), stripRef(send.to), name) : { direction: "sent" }),
      ...(send?.hash !== undefined ? { msg_hash: send.hash } : {}),
      ...(send?.summary !== undefined ? { summary: send.summary } : {}),
      ...(send?.body !== undefined ? { body: send.body } : {}),
    };
    if (item.error === null) this.add("talk", talkText(name, SENT), ["talk"], at, null, detail);
    else this.add("talk", talkText(name, refused(item.error) ? REFUSED : UNDELIVERED), ["talk", "alert"], at, null, detail);
  }

  /**
   * 本文かタイトルを書き換えた issue と PR は、書き換えを記録する（フックで記録した呼び出しは重ねない）。
   * den の起動より前と、書き換えを覚える間より古い書き換えは記録しない（トランスクリプトを頭から読み直したときに、古い書き換えをまとめて記録しない）。
   * 時刻のない記録は、いつの書き換えか分からないので記録しない。
   */
  private rewrote(item: ItemOf<"github">): void {
    const { record, repos } = this.source;
    if (item.at === null || item.at < this.deps.startedAt || item.at < this.deps.now() - REREAD_SHOWN_MS) return;
    for (const action of item.actions) {
      const found = workRepo({ repo: action.repo, path: null }, item.meta.cwd, record, repos);
      if (found) this.deps.noteRewrite(found, action.number, item.id);
    }
  }

  /** コマンドのルールの当たり。 */
  private matched(item: ItemOf<"rules">, at: number): void {
    const { record, repo, repos } = this.source;
    const context = ruleContext(repo, repos);
    for (const match of item.matches) {
      // 差し込みで例外を投げた記録だけを飛ばし、ほかの記録と読み取り位置は進める
      let event: ReturnType<typeof renderMatch>;
      try {
        event = renderMatch(match, context, true);
      } catch (error) {
        console.error(`talk: ${record.id} の :${match.rule ?? "?"} の記録を作れませんでした（${errorHead(error)}）`);
        continue;
      }
      if (event === null) continue;
      this.add(event.kind, event.text, event.tags, at, event.url, {
        ...this.common(item.meta, item.id),
        ...toolDetail(item.tool, item.failed),
        ...partDetail(item.tool, match.part),
        ...(event.rule !== null ? { rule: event.rule } : {}),
        // 取り出したタイトルは、URL のない記録にだけ入れる。URL があれば、GitHub のタイトルを写す・書き足す
        ...(event.title !== undefined && event.url === null ? { title: event.title } : {}),
      });
      // URL のない issue の作成（`gh issue create`。:create-assign で書き換えたものも）のリポジトリ。記録には持たない
      if (event.url === null && event.repo !== undefined && (match.base ?? match.rule) === "issue-create") this.pendingRepos.set(this.found.at(-1)!, event.repo);
      if (event.url !== null && (match.base ?? match.rule) === PULL_CREATE_RULE) this.pullCreates.add(this.found.at(-1)!);
    }
  }

  /** ツールやスキルの使用。den のツールとレビューのスキルは、レビューの指摘の回にも結ぶ。 */
  private async used(item: ItemOf<"used">, at: number): Promise<void> {
    const { record, repo, repos } = this.source;
    const { use, failed } = item;
    const { findings, bumpFindingsOf } = this.deps;
    const detail = { ...this.common(item.meta, item.id), ...toolDetail(item.tool, failed) };
    if (use.tool === "den") {
      // 相手の呼び名とリポジトリは、記録を書くときの den の人格とリポジトリで決める
      const target = (use.op === "turn_on" || use.op === "turn_off") && use.id !== null ? await this.deps.resolve(use.id).catch(() => null) : null;
      const event = denEvent(
        use,
        failed,
        () => (target ? sessionName(target[1], target[0].role) : null),
        (name) => repos.find((row) => row.name === name || row.fullName.toLowerCase() === name.toLowerCase())?.fullName ?? null,
      );
      this.add(event.kind, event.text, event.tags, at, event.url, { ...detail, ...(event.findings ? { findings: event.findings } : {}) });
      // 回を記録した人格と時刻を残す。スキルの回の引数は、これでその人格のレビューのスキルの呼び出しの記録から引く（listFindings）
      const done = use.op === "record_findings" && !failed ? use.done : undefined;
      if (done?.round !== undefined && done.pr !== null && findings.noteRecorder(done.repo_full, done.issue, done.round, record.id, at)) bumpFindingsOf(done.repo_full, repos);
      return;
    }
    if (use.tool === "review") {
      // サブエージェントの呼び出しは人格の記録より後に読むので、記録済みの回の引数が替わることがある。そのときはコンソールに読み直させる
      const target = use.repo ?? repo.fullName;
      if (!failed && findings.recordedSince(target, use.pr, record.id, at)) bumpFindingsOf(target, repos);
    }
    const event = use.tool === "review" ? reviewEvent(use, failed, repo.fullName) : useEvent(use, failed);
    this.add(event.kind, event.text, event.tags, at, event.url, detail);
  }
}

/** 読み取りをどこから、どう始めるか。 */
type Start = {
  mark: TranscriptMark;
  /** 人格の記録に追記がない。人格の記録は読まずに、サブエージェントの記録だけを読む（読み取り位置のほかのフィールドはそのまま）。 */
  idle: boolean;
  /** 位置の記録がない、またはファイルが作り直された。過去のやりとりを記録にしない。 */
  fresh: boolean;
  /** 記録にしない。`fresh` と、その途中で止めた読み取りの続き。 */
  quiet: boolean;
  /** サブエージェントの記録の読み取り位置。セッションが替わったら頭から読む（人格の記録が作り直されたときも）。 */
  subMarks: TranscriptMark["subagents"];
  /**
   * 初めて読む人格、人格の記録が作り直されたとき、セッションが替わったときは、読んだ時刻を覚え、サブエージェントの記録のそれより前の行を記録にしない。
   * 同じセッションの続きは前に覚えた時刻のまま。den が始めたセッション（freshMark で書いた頭から読む記録）は 0（すべて記録にする）。
   * 同じセッションで時刻を覚えていない位置（覚える前の den が書いた位置）は、今の時刻を覚える。
   */
  since: number;
};

/** `before` は人格の持つ読み取り位置、`mark` は読み始めた位置（セッションが替わっていなければ `before`）、`read` は読んだ追記分。 */
function startOf(before: TranscriptMark | null, mark: TranscriptMark, read: Appended, now: number): Start {
  const same = mark === before;
  const continued = same && !read.reset;
  const fresh = before === null || read.reset;
  return {
    mark,
    idle: continued && read.offset === mark.offset,
    fresh,
    quiet: fresh || (same && mark.quiet === true),
    subMarks: continued ? mark.subagents : undefined,
    since: continued ? (mark.subagentsSince ?? now) : now,
  };
}

/** 読み終えた後の読み取り位置。`subagents` はサブエージェントの記録の読み取り位置。人格の記録に追記がなければ、サブエージェントの分だけを変える。 */
function nextMark({ mark, idle, fresh, quiet, since }: Start, read: Appended, parsed: TalkOutcome, pending: Pending, subagents: TranscriptMark["subagents"]): TranscriptMark {
  // 読み残しがあるか（時間で止めた、1 回に読む量で止めた）
  const unfinished = !parsed.done || read.more;
  const absolute = (lines: number[]) => lines.map((at) => read.start + at);
  const own: TranscriptMark = idle ? mark : {
    sessionId: mark.sessionId,
    // 途中で止めたら、読んだ所までの位置にする
    offset: parsed.done ? read.offset : read.start + parsed.next,
    compactions: (fresh ? 0 : mark.compactions) + parsed.compactions,
    ...pending,
    // 初めて読む人格の過去の呼び出しは、結果が後から届いても記録にしない。読み残しがあるあいだは引き継ぐ
    rules: quiet && !unfinished ? {} : parsed.rules,
    uses: quiet && !unfinished ? {} : parsed.uses,
    tools: parsed.tools,
    refreshes: quiet && !unfinished ? {} : parsed.refreshes,
    ...(quiet && unfinished ? { quiet: true as const } : {}),
    // まだ読んでいない、解析を打ち切った行は、次の読み取りで待たずにそのまま扱う
    ...(parsed.slow.length ? { slow: absolute(parsed.slow) } : {}),
    ...(parsed.skip.length ? { skip: absolute(parsed.skip) } : {}),
  };
  const { subagents: _, subagentsSince: __, ...rest } = own;
  return { ...rest, ...(subagents && Object.keys(subagents).length ? { subagents } : {}), subagentsSince: since };
}

/** 飛ばした行のログの文の後ろ。 */
function skipText(skip: TalkSkip): string {
  if (skip.reason === "slow") return "読むのに時間がかかるため、コマンドを解析せずに読み直しました";
  if (skip.reason === "timeout") return "コマンドを解析せずに読み直しても時間がかかるため飛ばしました";
  if (skip.reason === "failed") return `読む途中で解析が落ちたため飛ばしました（${skip.error}）`;
  return `例外のため飛ばしました（${skip.error}）`;
}

/** den が始めたセッションの、まだ読んでいない位置。頭から記録を検出し、サブエージェントの記録もすべて記録にする（`subagentsSince` は 0）。 */
export function freshMark(sessionId: string): TranscriptMark {
  return { sessionId, offset: 0, compactions: 0, sends: {}, commands: {}, rules: {}, uses: {}, tools: {}, refreshes: {}, subagentsSince: 0 };
}

/** 人格どうしのメッセージのフィールド（本文と要約のほか）。 */
function talkDetail(direction: "sent" | "received", peer: string | null, address: string | null, name: string | null): EventDetail {
  return {
    direction,
    ...(peer !== null ? { peer } : {}),
    ...(address !== null ? { peer_address: address } : {}),
    ...(name !== null ? { peer_name: name } : {}),
  };
}

/** ツールのフィールド。`tool` は結果を待っていた呼び出しの伏せた入力（分からなければ null）。 */
function toolDetail(tool: ToolInput | null, failed: boolean): EventDetail {
  return {
    ...(tool ? { tool: tool.tool } : {}),
    ...(tool?.command !== undefined ? { command: tool.command } : {}),
    ...(tool?.description !== undefined ? { description: tool.description } : {}),
    ...(tool?.path !== undefined ? { path: tool.path } : {}),
    ...(tool?.input !== undefined ? { input: tool.input } : {}),
    failed: failed ? 1 : 0,
  };
}

/** コマンドのルールの記録の、伏せたコマンドのうち検出した単純なコマンドの範囲のフィールド（rules.ts の partSpan）。分からなければ空。 */
function partDetail(tool: ToolInput | null, part: RulePart | undefined): EventDetail {
  const span = part !== undefined && tool?.command !== undefined ? partSpan(tool.command, part) : null;
  return span ? { part_from: span[0], part_to: span[1] } : {};
}

/** コマンドのルールの記録に差し込む、人格のリポジトリと repos.json の一覧。 */
function ruleContext(repo: Repo, repos: readonly Repo[]): RuleContext {
  return { own: repo.fullName, repos: repos.map((item) => ({ name: item.name, full: item.fullName, path: item.path })) };
}

/** 人格どうしのメッセージの記録の文。本文は出さない。issue の担当（名前が `#<番号> - ` で始まる相手）は「#72 の担当」、直せなかった相手は「ほかのセッション」。 */
function talkText(name: string | null, tail: string): string {
  if (name === null) return `${OTHER_SESSION}${tail}`;
  const issue = issueOfName(name);
  return issue === null ? `${name} ${tail}` : `#${issue} の担当${tail}`;
}
