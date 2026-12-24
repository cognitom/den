import { mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import supportHelloText from "../../prompts/support-hello.md" with { type: "text" };
import supportMorningText from "../../prompts/support-morning.md" with { type: "text" };
import supportNotesText from "../../prompts/support-notes.md" with { type: "text" };
import supportStart from "../../prompts/support-start.md" with { type: "text" };
import supportWakeText from "../../prompts/support-wake.md" with { type: "text" };
import { FILTER_FILES } from "../filter/filter-files.ts";
import { sameFile, writeAtomic } from "./fs-util.ts";
import { fillPrompt, promptText } from "./prompts.ts";
import type { Repo } from "./repos.ts";
import { BUNDLED_DIR, SHARED_DIR } from "./shared-memory.ts";

/**
 * 人格「🛟 サポート」の id。どのリポジトリにも属さず、den の設定のディレクトリ（`~/.config/den/`）で動く。
 * 短縮名の形（`[a-z0-9-]+`）でない名前にして、`repos.json` のリポジトリのメインと担当の id に重ならないようにする（メモリの場所も、外したリポジトリのメモリとして消されない）。
 */
export const SUPPORT_ID = "_support";

/** サポートの今できることと進め方をまとめた、den のプラグインのスキル（`plugin/skills/support`）。`<プラグイン>:<スキル>` の形。 */
export const SUPPORT_SKILL = "den:support";

/** サポートが確かめずに使う den のプラグインのスキル（`Skill(<名前>)` で許す。サポートは `dontAsk` なので、許していないスキルは断られる）。 */
export const SUPPORT_SKILLS = [SUPPORT_SKILL, "den:oyasumi", "den:den", "den:nap", "den:meeting"] as const;

/** サポートが会議（#646）の議長を務めるときの進め方をまとめた、den のプラグインのスキル（`plugin/skills/meeting`）。 */
export const MEETING_SKILL = "den:meeting";

/**
 * サポートを起動するときに、チャットの最初に送るあいさつ（`prompts/support-hello.md`・`prompts/support-morning.md`）。
 * 指示はシステムプロンプト（`--append-system-prompt`）で渡し、チャットは利用者のあいさつから始まるように見せる。
 */
export const SUPPORT_HELLO = promptText(supportHelloText);
/** ひと眠りで起こすときのあいさつ。 */
export const SUPPORT_MORNING = promptText(supportMorningText);

/*
 * システムプロンプトは、同じセッションの再開でもコンテキスト圧縮の後でも残る。指示は 1 回きりの頼みでなく、いつ読んでも正しい形
 * （このセッションの最初のあいさつを受けたら…。会話の途中のあいさつには、あいさつで返す）で書く。
 */

/**
 * サポートを新しく起動するときの指示（システムプロンプトに足す）。1 行目はサポートへのプロンプト（`prompts/support-start.md`）で、最初のあいさつを受けて今できることの名前を示させ、
 * スキルが見つからなければ（den 本体だけ更新されて、プラグインが古いまま）、診断してプラグインの更新を利用者に頼ませる。続けて `supportNotes` を足す。
 * `denCommand` は、PATH にない den を動かしていればその実行ファイルの絶対パス、なければ `den`。
 */
export function supportPrompt(denCommand: string): string {
  return `${fillPrompt(supportStart, { den: denCommand, skill: SUPPORT_SKILL })}\n\n${supportNotes(denCommand)}`;
}

/**
 * サポートをひと眠りで起こすときの指示（システムプロンプトに足す）。このセッションが眠る前の日記 `diary` を引き継いで始まることを伝え、
 * 最初のあいさつを受けてその日記を黙って読み、やりかけのことは並べずに、起動したときと同じ今できることを選択肢で示させる（`prompts/support-wake.md`）。
 * やりかけのことは、頼まれたときやきっかけが来たときに続けさせる。スキルが見つからないときのプロンプトも、起動の指示と同じく足す。前のセッションの URL があれば、先頭の段落に添える。続けて `supportNotes` を足す。
 */
export function supportWakePrompt(diary: string, previousUrl: string | null, denCommand: string): string {
  return `${fillPrompt(supportWakeText, { diary, previousUrl, den: denCommand, skill: SUPPORT_SKILL })}\n\n${supportNotes(denCommand)}`;
}

/**
 * サポートに伝える、スキルの使い方と den のコマンドの打ち方（`prompts/support-notes.md`）。起動の指示とひと眠りの指示（どちらもシステムプロンプト）の両方に足す。
 * 今できること（診断、取り込みなど）とその進め方は den のプラグインのスキル `den:support` にまとめ、指示にはそれを使うことだけを書く。
 * den のスキル（`den:support`・`/den:oyasumi` など）は、ここで伝えた実行ファイル `denCommand` で den のコマンドを打つ。
 */
export function supportNotes(denCommand: string): string {
  return fillPrompt(supportNotesText, { den: denCommand, skill: SUPPORT_SKILL });
}

/** サポートに打たせる den の実行ファイル。PATH にない den を動かしていればその絶対パス（`denCommands` の最初）、なければ `den`。 */
export function supportDenCommand(denCommands: readonly string[] = []): string {
  return denCommands[0] ?? "den";
}

/**
 * PATH の den でない den を動かしていれば、その実行ファイル（`denCommands` に渡す）。名前が `den` でない（`bun src/cli.ts` など）か、
 * PATH の den（`onPath`）とシンボリックリンクをたどって同じなら空。
 */
export async function offPathDen(self: string, onPath: string | null): Promise<string[]> {
  if (basename(self) !== "den") return [];
  if (onPath && (await sameFile(onPath, self))) return [];
  return [self];
}

/** issue とマージ権を扱うツールにサポートが来たときの理由。 */
export const SUPPORT_NO_ISSUES = "サポートは issue と PR を扱いません";

/** サポートが読む設定の出どころ（`--setting-sources`）。利用者の設定は読まず、要る分だけを `--settings` のファイルで渡す。 */
export const SUPPORT_SETTING_SOURCES = "project,local";

/**
 * 利用者の設定から、サポートに渡さない鍵。許可と sandbox とフックと、プロジェクトの MCP サーバーの承認は受け継がない（プラグインや Remote Control の設定は渡す）。
 */
const DROPPED_KEYS = ["permissions", "sandbox", "hooks", "enableAllProjectMcpServers", "enabledMcpjsonServers"] as const;

/** サポートを、人格の一覧で使うリポジトリの形にする。既定のプロファイルで動く。`owner/repo` は持たない（空）。 */
export function supportRepo(dir: string): Repo {
  return { name: SUPPORT_ID, displayName: "サポート", emoji: "🛟", fullName: "", path: dir, group: null };
}

export function isSupport(repo: Repo): boolean {
  return repo.name === SUPPORT_ID;
}

/**
 * サポートに `--settings` で渡す設定。利用者の設定 `user` から `DROPPED_KEYS` を除き、サポートの権限とメモリの場所を足す。
 * 読むのは作業ディレクトリ `dir` の中だけ、書くのはメモリの置き場所（サポート自身のメモリの場所 `memoryDir`（なければ `<dir>/memory/_support`）の親。
 * 会議（#646）で、各リポジトリのメモリの元のファイルを書く。共有のメモリ `_shared/` は容量を確かめる den のツールで書くので、Edit は断る。#985）の中と、
 * サポート自身の日記（`handoffFile`。設定のディレクトリの `handoffs/_support.md`。ひと眠りの前に日記を書き、`den oyasumi _support` で眠る。設定の git がなければ許さない）と、
 * カスタムフィルターの例の一覧（`<dir>/filter.md`。コマンドフィルターの調整で直す。ルールのファイルは `den filter build --user` が書く）だけ、
 * コマンドは `den` だけを、スキルは den のプラグインのもの（`SUPPORT_SKILLS`）だけを確かめずに使い、ほかは確かめる代わりに断る（`dontAsk`）。
 * 作業ディレクトリのほかに、各プロファイルのトランスクリプト（`profileDirs` の `projects/`。コマンドフィルターの調整で、人格の打った Bash のコマンドを読む）を読む。
 * 書く許可は足さない。作業ディレクトリの外なので、`additionalDirectories` にも足す（`blockReadsOutsideWorkingDirectories` で断られないように）。
 * パスは絶対パス（`//<パス>/**`）で書く（先頭が `/` 1 つの形は、設定のファイルからの相対に読まれる）。
 * `denCommands` は `den` のほかに許す den の実行ファイルの絶対パス（PATH にない den を動かしているとき）。
 */
export function supportSettings(
  dir: string,
  user: Record<string, unknown> = {},
  denCommands: readonly string[] = [],
  memoryDir?: string,
  handoffFile?: string,
  profileDirs: readonly string[] = [],
): Record<string, unknown> {
  const root = `/${resolve(dir)}`;
  const memory = `/${dirname(resolve(memoryDir ?? join(dir, "memory", SUPPORT_ID)))}`;
  const handoff = handoffFile ? [`Edit(/${resolve(handoffFile)})`] : [];
  const transcripts = [...new Set(profileDirs.map((profile) => join(resolve(profile), "projects")))];
  const commands = [...new Set(["den", ...denCommands])];
  const kept = inheritedSettings(user);
  return {
    ...kept,
    ...(memoryDir ? { autoMemoryDirectory: memoryDir } : {}),
    permissions: {
      defaultMode: "dontAsk",
      allow: [
        `Read(${root}/**)`,
        ...transcripts.map((projects) => `Read(/${projects}/**)`),
        `Edit(${memory}/**)`,
        ...handoff,
        `Edit(${root}/${FILTER_FILES.examples})`,
        ...commands.map((command) => `Bash(${command} *)`),
        ...SUPPORT_SKILLS.map((skill) => `Skill(${skill})`),
        "mcp__plugin_den_den__*",
      ],
      // 共有のメモリの項目は、容量とコアルールを確かめる den のツール（write_shared_memory・remove_memory・propose_core_rule）でだけ書く（#985・#1101）。
      // 同梱ルール（_den/）は den だけが書く（#1300）
      deny: [`Edit(${memory}/${SHARED_DIR}/**)`, `Edit(${memory}/${BUNDLED_DIR}/**)`],
      ...(transcripts.length ? { additionalDirectories: transcripts } : {}),
      blockReadsOutsideWorkingDirectories: true,
    },
  };
}

/**
 * サポートの作業ディレクトリを作り、`--settings` で渡す設定を `file` に書く（`0600`。利用者の設定の `env` などを含むので、引数には載せない）。
 * 利用者の設定はプロファイルの `settings.json`（`profileDir`）。読めないか JSON のオブジェクトでなければ、受け継がずに書く。
 * 同じセッションを再開するときは起動したときのオプション（このファイルのパス）が残るので、再開の前にも書き直す。
 */
export async function writeSupportSettings(options: {
  file: string;
  dir: string;
  profileDir: string;
  denCommands?: readonly string[];
  memoryDir?: string;
  /** サポートに書かせる日記（設定のディレクトリの `handoffs/_support.md`）。den がサポートの保存した日記として読むパスと同じもの（`Canon.handoffFile`）を渡す。 */
  handoffFile?: string;
  /** トランスクリプト（`<プロファイル>/projects/`）を読ませるプロファイルのディレクトリ。既定のプロファイルと、選べるプロファイル。ディレクトリのないものは除く。 */
  profileDirs?: readonly string[];
}): Promise<void> {
  await mkdir(options.dir, { recursive: true, mode: 0o700 });
  await mkdir(dirname(options.file), { recursive: true, mode: 0o700 });
  const user = await readUserSettings(join(options.profileDir, "settings.json"));
  // ディレクトリのないプロファイル（repos.json にあるが、まだサインインしていないものなど）には、読む許可を付けない
  const profiles = options.profileDirs ?? [];
  const present = await Promise.all(profiles.map((profile) => stat(profile).then((info) => info.isDirectory(), () => false)));
  const profileDirs = profiles.filter((_, index) => present[index]);
  const text = `${JSON.stringify(supportSettings(options.dir, user, options.denCommands ?? [], options.memoryDir, options.handoffFile, profileDirs), null, 2)}\n`;
  if ((await Bun.file(options.file).text().catch(() => null)) !== text) await writeAtomic(options.file, text, 0o600);
}

/** 利用者の設定 `user` から、受け継がない鍵（`DROPPED_KEYS`）を除いたもの。レポートのセッション（#1051）にも使う。 */
export function inheritedSettings(user: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(user).filter(([key]) => !(DROPPED_KEYS as readonly string[]).includes(key)));
}

/** 利用者の設定のファイルを読む。読めないか JSON のオブジェクトでなければ空。 */
export async function readUserSettings(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await Bun.file(file).text());
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
