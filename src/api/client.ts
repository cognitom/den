import type { CanonConnected, CanonPushState, CanonRemote, CanonVisibility } from "../config/canon.ts";
import type { PersonaDetail } from "../desk/event-desk.ts";
import type { DaemonState } from "../manager.ts";
import type { PersonaStatus, PersonaSummary } from "../desk/persona-desk.ts";
import type { SplitWait } from "../desk/power-desk.ts";
import { fstatSync } from "node:fs";
import { resolve } from "node:path";
import { hasMergeRight } from "../state/merge.ts";
import type { AddedRepo, ScanResult } from "../config/repos.ts";

/** Unix ソケットの管理 API を呼ぶコマンド。デーモンは起動しない。 */
export const CLIENT_COMMANDS = ["list", "whoami", "get", "turn_on", "turn_off", "retire", "split", "diary", "oyasumi", "repos", "backup"] as const;
export type ClientCommand = (typeof CLIENT_COMMANDS)[number];

export const CLIENT_USAGE = [
  "den list [--text]",
  "den whoami [--text]",
  "den get <id> [--text]",
  "den turn_on <id> [--text]",
  "den turn_off <id> [--text]",
  "den retire <id> [--text]",
  "den split <repo> <name> [--from <id>] [--group <group>] [--text]",
  "den diary <id> [--text] < 日記.md",
  "den oyasumi <id> [--text]",
  "den repos add <owner/repo> <ディレクトリ> [--text]",
  "den repos scan <ディレクトリ> [--text]",
  "den backup [--text]",
  "den backup connect <owner/repo> [--public] [--text]",
  "den backup disconnect [--text]",
  "den backup pause|resume [--text]",
].join("\n");

/** 応答を待つ上限。デーモンのアイドル切断（120 秒）より長くし、デーモンが応答しないときの備えにする。 */
export const CLIENT_TIMEOUT_MS = 180_000;

export type ClientOptions = {
  socket: string;
  /** `diary` が日記を読む。既定は標準入力。 */
  stdin?: () => Promise<string>;
  /** `oyasumi` が日記を読む。既定は `readOyasumiStdin`。 */
  oyasumiStdin?: () => Promise<OyasumiStdin>;
  /** 既定は CLIENT_TIMEOUT_MS。 */
  timeoutMs?: number;
  /** `repos` の相対パスを解く場所。既定は今のディレクトリ。 */
  cwd?: string;
  /** `whoami` が引くセッション。既定は環境変数 `CLAUDE_CODE_SESSION_ID`。 */
  sessionId?: string;
  out: (text: string) => void;
  err: (text: string) => void;
};

type Call = { method: "GET" | "POST"; path: string; body?: Record<string, unknown> };

class UsageError extends Error {}

export function isClientCommand(value: string | undefined): value is ClientCommand {
  return (CLIENT_COMMANDS as readonly string[]).includes(value ?? "");
}


/** コマンドを実行し、終了コードを返す。成功は 0、API のエラーと接続の失敗は 1、使い方の誤りは 2。 */
export async function runClient(command: ClientCommand, args: string[], options: ClientOptions): Promise<number> {
  let call: Call;
  let text: boolean;
  try {
    ({ call, text } = parse(command, args, options.cwd ?? process.cwd()));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    options.err(`${error.message}\n使い方:\n${CLIENT_USAGE}`);
    return 2;
  }

  const sessionId = options.sessionId ?? process.env.CLAUDE_CODE_SESSION_ID ?? "";
  if (command === "whoami" && !sessionId) {
    options.err("den の人格ではありません（CLAUDE_CODE_SESSION_ID がありません）");
    return 1;
  }

  if (command === "diary") {
    const text = await (options.stdin ?? (() => Bun.stdin.text()))();
    if (!text.trim()) {
      options.err("日記を標準入力から渡してください");
      return 2;
    }
    call.body = { text };
  }
  // oyasumi は、標準入力が普通のファイルで内容があれば、ボディの text として送る（den oyasumi <id> < 日記.md は、その日記で起こす）
  // パイプは読まずに、保存した日記で起こす。読まないことを 1 行添える
  if (command === "oyasumi") {
    const { text, pipe } = await (options.oyasumiStdin ?? (() => readOyasumiStdin()))();
    if (pipe) options.err(OYASUMI_PIPE);
    if (text.trim()) call.body = { text };
  }

  const timeoutMs = options.timeoutMs ?? CLIENT_TIMEOUT_MS;
  let response: Response;
  let raw: string;
  try {
    response = await fetch(`http://den${call.path}`, {
      unix: options.socket,
      method: call.method,
      headers: call.body ? { "content-type": "application/json" } : undefined,
      body: call.body ? JSON.stringify(call.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    raw = await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      options.err(`den のレスポンスが ${Math.round(timeoutMs / 1000)} 秒でありません: ${options.socket}`);
    } else {
      options.err(`den に接続できません: ${options.socket}`);
    }
    return 1;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = undefined;
  }

  if (!response.ok) {
    if (text) {
      const body = data as { error?: unknown; message?: unknown } | undefined;
      const message = typeof body?.message === "string" ? body.message : raw || response.statusText;
      const code = typeof body?.error === "string" ? body.error : String(response.status);
      options.err(`${code}: ${message}`);
    } else {
      options.err(data === undefined ? JSON.stringify({ error: String(response.status), message: raw }) : JSON.stringify(data));
    }
    return 1;
  }
  if (data === undefined) {
    options.err(`den のレスポンスを読めません: ${raw}`);
    return 1;
  }
  if (command === "whoami") {
    const me = whoami(data as { daemon: DaemonState & { web_origin?: string | null }; personas: PersonaSummary[] }, sessionId);
    if (!me) {
      options.err("den の人格ではありません");
      return 1;
    }
    data = me;
  }

  options.out(text ? format(command, data) : JSON.stringify(data, null, 2));
  return 0;
}

/** `den oyasumi` が読んだ標準入力。`pipe` は、標準入力がパイプ（やソケット）だったので読まなかった。 */
export type OyasumiStdin = { text: string; pipe: boolean };

/** 標準入力がパイプで読まなかったときに出す 1 行。 */
export const OYASUMI_PIPE = "標準入力がパイプなので読みません。保存した日記で起こします（日記は den diary で保存するか、den oyasumi <id> < 日記.md で渡してください）";

/**
 * `den oyasumi` が読む標準入力。普通のファイル（`< 日記.md` のリダイレクト）のときだけ読み、パイプ・端末・ソケットなどは読まずに空を返す
 * （Bash のツールから打つと、標準入力が閉じられないパイプのことがあり、読むとひと眠りが止まったままになる）。調べられなければ読まない。
 */
export async function readOyasumiStdin(fd = 0): Promise<OyasumiStdin> {
  try {
    const info = fstatSync(fd);
    if (info.isFile()) return { text: await Bun.file(fd).text(), pipe: false };
    return { text: "", pipe: info.isFIFO() || info.isSocket() };
  } catch {
    // 標準入力がない
    return { text: "", pipe: false };
  }
}

function parse(command: ClientCommand, args: string[], cwd: string): { call: Call; text: boolean } {
  const positional: string[] = [];
  let text = false;
  let from: string | undefined;
  let visible = false;
  let group: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--text") text = true;
    else if (arg === "--public" && command === "backup") visible = true;
    else if (arg === "--from" && command === "split") {
      const value = args[++i];
      if (value === undefined) throw new UsageError("--from に値がありません");
      from = value;
    } else if (arg.startsWith("--from=") && command === "split") from = arg.slice("--from=".length);
    else if (arg === "--group" && command === "split") {
      const value = args[++i];
      if (value === undefined) throw new UsageError("--group に値がありません");
      group = value;
    } else if (arg.startsWith("--group=") && command === "split") group = arg.slice("--group=".length);
    else if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    } else if (arg.startsWith("--")) throw new UsageError(`知らないオプションです: ${arg}`);
    else positional.push(arg);
  }

  // 空の引き継ぎ元は、黙ってまっさらな担当にしない（まっさらなら --from を付けない）
  if (from === "") throw new UsageError("--from に引き継ぎ元の id を書いてください（まっさらに始めるなら --from を付けません）");
  if (command === "repos") return { call: reposCall(positional, cwd), text };
  if (command === "backup") return { call: backupCall(positional, visible), text };
  const expected = command === "list" || command === "whoami" ? 0 : command === "split" ? 2 : 1;
  if (positional.length !== expected) throw new UsageError(`引数の数が違います: den ${command}`);
  const enc = encodeURIComponent;

  if (command === "list" || command === "whoami") return { call: { method: "GET", path: "/personas" }, text };
  if (command === "get") return { call: { method: "GET", path: `/personas/${enc(positional[0]!)}` }, text };
  if (command === "split") {
    const body: Record<string, unknown> = { name: positional[1]! };
    if (from !== undefined) body.from = from;
    if (group !== undefined) body.group = group;
    return { call: { method: "POST", path: `/personas/${enc(positional[0]!)}/split`, body }, text };
  }
  return { call: { method: "POST", path: `/personas/${enc(positional[0]!)}/${command}` }, text };
}

/** `den repos add|scan`。相対パスは `cwd` から解く（`~` から始まる形はそのまま den に渡す）。 */
function reposCall(positional: string[], cwd: string): Call {
  const [sub, ...rest] = positional;
  const dir = (value: string) => (value === "~" || value.startsWith("~/") ? value : resolve(cwd, value));
  if (sub === "add") {
    if (rest.length !== 2) throw new UsageError("引数の数が違います: den repos add");
    return { method: "POST", path: "/repos", body: { repo: rest[0]!, dir: dir(rest[1]!) } };
  }
  if (sub === "scan") {
    if (rest.length !== 1) throw new UsageError("引数の数が違います: den repos scan");
    return { method: "POST", path: "/repos/scan", body: { dir: dir(rest[0]!) } };
  }
  throw new UsageError(sub === undefined ? "den repos のあとに add か scan を書いてください" : `知らないサブコマンドです: den repos ${sub}`);
}

/** `den backup [connect|disconnect|pause|resume]`。`--public` は connect だけ。 */
function backupCall(positional: string[], visible: boolean): Call {
  const [sub, ...rest] = positional;
  if (visible && sub !== "connect") throw new UsageError("--public は den backup connect に付けます");
  if (sub === undefined) return { method: "GET", path: "/backup" };
  if (sub === "connect") {
    if (rest.length !== 1) throw new UsageError("引数の数が違います: den backup connect");
    return { method: "POST", path: "/backup/connect", body: { repo: rest[0]!, visibility: visible ? "public" : "private" } };
  }
  if (sub === "disconnect") {
    if (rest.length !== 0) throw new UsageError("引数の数が違います: den backup disconnect");
    return { method: "POST", path: "/backup/disconnect" };
  }
  if (sub === "pause" || sub === "resume") {
    if (rest.length !== 0) throw new UsageError(`引数の数が違います: den backup ${sub}`);
    return { method: "POST", path: "/backup/sync", body: { sync: sub === "resume" } };
  }
  throw new UsageError(`知らないサブコマンドです: den backup ${sub}`);
}

const STATE_LABEL: Record<string, string> = {
  offline: "オフライン",
  starting: "起動中",
  online: "オンライン",
  error: "エラー",
};

/** `den whoami` が返す、セッション `sessionId` の人格。den のスキル（自分の id、コンソールの URL、ひと眠りを持ちかけてよいか）が使うフィールドだけ。 */
export type Whoami = Pick<PersonaSummary, "id" | "emoji" | "display_name" | "role"> & { web_origin: string | null; nap_offer: boolean; nap_hours: string | null };

function whoami({ daemon, personas }: { daemon: DaemonState & { web_origin?: string | null }; personas: PersonaSummary[] }, sessionId: string): Whoami | null {
  const p = personas.find((row) => row.session_id === sessionId);
  if (!p) return null;
  return { id: p.id, emoji: p.emoji, display_name: p.display_name, role: p.role, web_origin: daemon.web_origin ?? null, nap_offer: daemon.nap_offer ?? true, nap_hours: daemon.nap_hours ?? null };
}

function format(command: ClientCommand, data: unknown): string {
  if (command === "list") return formatList(data as { daemon: DaemonState; personas: PersonaSummary[] });
  if (command === "whoami") {
    const me = data as Whoami;
    return `${me.emoji} ${me.display_name}${me.role ? `/${me.role}` : ""}\nid: ${me.id}`;
  }
  if (command === "repos") return formatRepos(data as AddedRepo | ScanResult);
  if (command === "backup") return formatCanon(data as CanonText);
  if (command === "retire") return `おいとましました: ${(data as { id: string }).id}`;
  if (command === "diary") {
    const saved = data as { file: string; usable?: boolean; split?: string };
    if (saved.split !== undefined) return `引き継ぎの日記を送りました: ${saved.file}\n増やす担当: ${saved.split}`;
    const line = `日記を保存しました: ${saved.file}`;
    return saved.usable === false ? `${line}\nden のひと眠りの通知も、利用者の /den:oyasumi もないので、この日記はひと眠りには使えません` : line;
  }
  if (command === "oyasumi") return `ひと眠りしました: ${(data as PersonaStatus).id}\n${formatDetail(data as PersonaStatus)}`;
  if (command === "split" && "asked_at" in (data as object)) {
    const wait = data as SplitWait;
    return `${wait.from_name} に日記を頼みました。日記が届いたら「${wait.name}」を起こします: ${wait.id}`;
  }
  return formatDetail(data as PersonaStatus);
}

function formatList({ daemon, personas }: { daemon: DaemonState; personas: PersonaSummary[] }): string {
  const on = personas.filter((p) => p.state !== "offline").length;
  const rows = personas.map((p) => [
    `${p.emoji} ${p.id}`,
    stateLabel(p),
    time(p.last_active),
    [p.caffeinate ? "自動復帰" : "", p.group ? `プロファイル ${p.group}` : ""].filter(Boolean).join(" "),
  ]);
  // 全角文字と絵文字を 2 桁と数え、端末の表示幅で列をそろえる。
  const widths = [0, 1, 2].map((i) => Math.max(0, ...rows.map((r) => Bun.stringWidth(r[i]!))));
  const pad = (cell: string, width: number) => cell + " ".repeat(Math.max(0, width - Bun.stringWidth(cell)));
  const lines = rows.map((r) => r.map((cell, i) => (i < 3 ? pad(cell, widths[i]!) : cell)).join("  ").trimEnd());
  return [`オンライン ${on}/${daemon.max_online}`, ...lines].join("\n");
}

function formatRepos(data: AddedRepo | ScanResult): string {
  const added = (repo: AddedRepo) => `足しました: ${repo.name}  ${repo.repo}  ${repo.path}${repo.cloned ? "（clone した）" : ""}`;
  if (!("added" in data)) return added(data);
  const lines = [
    ...data.added.map(added),
    ...data.conflicts.map((c) => `短縮名か owner/repo が重なるので足しません:${c.name}  ${c.repo}  ${c.path}（すでに ${c.existing.name}  ${c.existing.repo}  ${c.existing.path}）`),
    ...data.skipped.map((s) => `飛ばしました: ${s.path}（${s.reason}）`),
  ];
  return lines.length ? lines.join("\n") : "足すリポジトリはありません";
}

/** `den backup` を見た応答。 */
type CanonView = { dir?: string; remote: CanonRemote | null; sync: boolean | null; account: string | null; visibility: CanonVisibility | null; push: CanonPushState | null };
/** `den backup connect` の応答。 */
type CanonConnect = CanonConnected & { sync: boolean; pushed: boolean; push_error: string | null };
/** `den backup pause|resume` の応答。 */
type CanonSync = { sync: boolean; changed: boolean; connected: boolean; pushed: boolean; push_error: string | null };
/** `den backup` の応答（見る・つなぐ・外す・止める・再開するのどれか）。 */
type CanonText = CanonView | CanonConnect | CanonSync | { removed: CanonRemote | null };

/** 送るのを止めているときの 1 行。 */
const PAUSED = "GitHub への push を一時停止しています（den backup resume で再開します）";

const where = (remote: CanonRemote) => `${remote.repo ?? remote.url}（${remote.name}）`;

/** すぐ試した push の結果の 1 行。試さなかった（つなぎ先かコミットがない）なら `idle`。 */
const pushLine = (data: { pushed: boolean; push_error: string | null }, idle: string | null): string | null =>
  data.pushed ? "push しました" : data.push_error ? `push できません（1 時間おいてリトライします）: ${data.push_error}` : idle;

function formatCanon(data: CanonText): string {
  if ("removed" in data) return data.removed ? `リモートを削除しました: ${where(data.removed)}` : "リモートはありません";
  if ("changed" in data) return formatCanonSync(data);
  if ("created" in data) {
    const lines = [`リモートを設定しました: ${where(data.remote)}${data.created ? `（${data.visibility === "public" ? "公開" : "非公開"}で作った）` : ""}`];
    const result = data.sync ? pushLine(data, "まだコミットがないので、次のコミットの後に push します") : PAUSED;
    if (result) lines.push(result);
    return lines.join("\n");
  }
  return formatCanonView(data);
}

/** `den backup pause|resume`。つなぎ先がなければ、そう分かる文にする。 */
function formatCanonSync(data: CanonSync): string {
  if (!data.sync) {
    const head = data.changed ? "GitHub への push を一時停止しました" : "もう GitHub への push を一時停止しています";
    return `${head}（${data.connected ? "リモートは残します" : "リモートはまだありません"}）`;
  }
  if (!data.connected) return `${data.changed ? "GitHub への push を再開しました" : "もう GitHub に push する設定です"}（リモートがまだないので、設定したら push します）`;
  if (!data.changed) return "もう GitHub に push しています（リトライ待ちがあれば、その時刻に push します）";
  const lines = ["GitHub への push を再開しました"];
  lines.push(pushLine(data, "まだコミットがないので、次のコミットの後に push します")!);
  return lines.join("\n");
}

function formatCanonView(data: CanonView): string {
  // 設定の手元の場所は、最後の行に出す
  const at = data.dir ? [`場所: ${data.dir}`] : [];
  return [...formatCanonRemote(data), ...at].join("\n");
}

/** `den backup` のつなぎ先と送った様子の行。 */
function formatCanonRemote(data: CanonView): string[] {
  const unknown = "GitHub に push するか（ON/OFF）を読めません";
  if (!data.remote) return ["リモートはありません", ...(data.sync === false ? [PAUSED] : data.sync === null ? [unknown] : [])];
  const lines = [`リモート: ${where(data.remote)}${data.visibility ? `（${data.visibility === "public" ? "公開" : "非公開"}）` : ""}`];
  const push = data.push;
  if (push) lines.push(`最後に push できた時刻: ${push.pushed_at === null ? "まだ push していません" : time(push.pushed_at)}`);
  if (data.sync === false) {
    lines.push(PAUSED);
    if (push?.state === "paused") lines.push("まだ push していないコミットがあります（再開したら push します）");
  } else if (data.sync === null) lines.push(unknown);
  else if (push) {
    if (push.state === "no_commits") lines.push("まだコミットがないので、次のコミットの後に push します");
    else if (push.state === "pending") {
      // 送り直す時刻が過ぎていれば（起動し直した後など）、次の見回りで送り直す
      const when = push.retry_at !== null && push.retry_at > Date.now() ? `${time(push.retry_at)} に` : "次の見回りで";
      lines.push(`push できません（${when}リトライします）: ${push.error ?? ""}`);
    }
    else if (push.state === "unsent") lines.push("まだ push していないコミットがあります（次の見回りで push します）");
  }
  return lines;
}

/** `get` の詳細と、ロックの中の操作の結果（`PersonaStatus`。記録を持たない）。 */
function formatDetail(p: PersonaStatus & Partial<Pick<PersonaDetail, "events">>): string {
  const lines = [
    `${p.emoji} ${p.display_name}${p.role ? `/${p.role}` : ""}`,
    `id: ${p.id}`,
    `リポジトリ: ${p.repo_full}`,
    `状態: ${stateLabel(p)}`,
    `最終活動: ${time(p.last_active)}`,
    `自動復帰: ${p.caffeinate ? "対象" : "対象外"}`,
    `プロファイル: ${p.group ?? "指定なし"}`,
  ];
  if (p.merge && hasMergeRight(p.merge)) lines.push(`マージ権: ${p.merge.mode === "all" ? "すべて" : p.merge.issues.map((n) => `#${n}`).join("、")}`);
  if (p.context_usage) lines.push(`コンテキスト使用量: ${Math.round(p.context_usage.ratio * 100)}% (${p.context_usage.tokens} tokens)`);
  if (p.session_url) lines.push(`セッション: ${p.session_url}`);
  if (p.events?.length) {
    lines.push("記録:");
    for (const event of p.events) lines.push(`  ${time(event.at)}  ${event.text}`);
  }
  return lines.join("\n");
}

function stateLabel(p: PersonaSummary): string {
  const label = STATE_LABEL[p.state] ?? p.state;
  return p.state === "online" && !p.connection_known ? "オンライン（未確認）" : label;
}

function time(value: number | null | undefined): string {
  if (value == null) return "-";
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
