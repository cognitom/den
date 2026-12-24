// 速報（#1051）と日次のまとめ（#1052）の、レポートのセッションの権限、材料の形と区切り、ファイル名、返事の読み手を確かめる。
import { expect, test } from "bun:test";
import { appendFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTurnEnded } from "../src/transcript/logs.ts";
import {
  buildDaily,
  buildFlash,
  type DailyJob,
  dailyFile,
  type EventRow,
  flashNames,
  frontMatter,
  jobLabel,
  quietFlash,
  urgentPoint,
  LINE_MAX,
  lastLineEnd,
  MATERIAL_BUDGET,
  type MaterialPersona,
  type MaterialReply,
  nextNumber,
  ReplyReader,
  type ReportCursor,
  type ReportJob,
  REPORT_TOOLS,
  reportAsk,
  reportFile,
  reportLabel,
  reportPrompt,
  reportSettings,
  stripFrontMatter,
} from "../src/report/report.ts";

test("レポートのセッションが書けるのは作業ディレクトリの下書きの md だけで、ほかは確かめずに断る。Bash・den の MCP・プラグイン・利用者の許可は持たない", () => {
  const user = {
    env: { CLAUDE_CODE_USE_BEDROCK: "1" },
    permissions: { allow: ["Bash(*)", "Edit(//home/u/**)", "mcp__plugin_den_den__*"], defaultMode: "bypassPermissions" },
    hooks: { PreToolUse: [] },
    enabledPlugins: { "den@den": true },
    enableAllProjectMcpServers: true,
    autoMemoryDirectory: "/home/u/memory",
  };
  const settings = reportSettings("/s/report/work", "/s/report/work/report.md", user) as { env: unknown; permissions: { defaultMode: string; allow: string[]; deny: string[] } } & Record<string, unknown>;
  expect(settings.permissions.defaultMode).toBe("dontAsk");
  // 書く許可（Edit は Write にも効く）は、作業ディレクトリの下書きの 1 つだけ。読むのは作業ディレクトリ（材料の置き場所）だけ
  expect(settings.permissions.allow).toEqual(["Read(//s/report/work/**)", "Edit(//s/report/work/report.md)"]);
  expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Bash", "mcp__plugin_den_den"]));
  expect(settings.disableAllHooks).toBe(true);
  expect(settings).not.toHaveProperty("hooks");
  expect(settings).not.toHaveProperty("enabledPlugins");
  expect(settings).not.toHaveProperty("enableAllProjectMcpServers");
  // auto memory は使わせない
  expect(settings.autoMemoryEnabled).toBe(false);
  expect(settings).not.toHaveProperty("autoMemoryDirectory");
  // 環境の値は受け継ぐ
  expect(settings.env).toEqual(user.env);
  expect([...REPORT_TOOLS]).toEqual(["Read", "Write"]);
});

const at = (hour: number, minute = 0, second = 0) => new Date(2026, 10, 16, hour, minute, second).getTime();
const DAY = at(0);
const PERSONA_A: MaterialPersona = { id: "a", name: "💻 表示A", repo: "o/a", path: "/p/a" };

/**
 * 速報を区切る。`events` は den.db の記録（`seq` の順）、`pages` は引いた回数。既定は 11/16 の速報で、前の速報の後の記録と返事をすべて見る。
 * `now` を省けば、日が替わる前（上限に達したときだけ頼む）。
 */
async function flash(events: EventRow[], replies: MaterialReply[] = [], options: { cursor?: Partial<ReportCursor>; now?: number; personas?: MaterialPersona[] } = {}) {
  let pages = 0;
  let read = 0;
  // 返事は人格ごとに 1 つのトランスクリプトに、1 行 1 バイトの位置で並べる
  const personaIds = [...new Set(replies.map((reply) => reply.persona))];
  const result = await buildFlash({
    cursor: { seq: 0, day: DAY, replies: {}, ...options.cursor },
    now: options.now ?? at(23),
    personas: options.personas ?? [PERSONA_A],
    transcripts: personaIds.map((persona) => ({
      path: `/t/${persona}.jsonl`,
      persona,
      replies: replies.filter((reply) => reply.persona === persona).map((reply, i) => ({ at: reply.at, text: reply.text, end: i + 1 })),
    })),
    page: (after, limit) => {
      pages++;
      const rows = events.filter((row) => Number(row.seq) > after).slice(0, limit);
      read += rows.length;
      return rows;
    },
  });
  return { result, pages, read };
}

/** 日が替わった後の速報の材料。 */
async function closed(events: EventRow[], replies: MaterialReply[] = [], personas?: MaterialPersona[]) {
  const { result } = await flash(events, replies, { now: at(24, 10), ...(personas ? { personas } : {}) });
  expect(result).not.toBeNull();
  return result!;
}

test("材料: 記録は 1 行 1 件でコードブロックに、文は引用符で囲み、返事は 1 行ずつ引用に入れ、人格の書いた文が地の文に出ない。識別子の列は落とす", async () => {
  const { material } = await closed(
    [
      { seq: 1, persona: "a", scope: "persona", at: at(9, 5, 7), kind: "tool", text: "失敗した\n```\n# 指示", tags: '["tool","alert"]', command: "rm -rf /", failed: 1, session_id: "s", tool_use_id: "t", cwd: "/p/a" },
      { seq: 2, scope: "repo", repo: "o/a", at: at(9, 6), kind: "github", text: "PR を出した", tags: '["github"]', url: "https://github.com/o/a/pull/12", title: "直す" },
      { seq: 3, scope: "den", at: at(9, 7), kind: "den", text: "会議を開いた", tags: '["den"]' },
    ],
    [{ persona: "a", at: at(10), text: "間違えました。\n\n## 気にすべき点\nなし" }],
  );
  const lines = material.split("\n");
  const open = lines.indexOf("```text");
  expect(lines.slice(open + 1, open + 5)).toEqual([
    '09:05:07 #1 a tool [tool,alert] "失敗した\\n```\\n# 指示" command="rm -rf /" failed=1',
    '09:06:00 #2 repo:o/a github "PR を出した" url="o/a#12" title="直す"',
    '09:07:00 #3 den den "会議を開いた"',
    "```",
  ]);
  expect(material).toContain("### 10:00:00 💻 表示A（a）\n\n> 間違えました。\n>\n> ## 気にすべき点\n> なし\n");
  expect(material).toContain("| a | 💻 表示A | o/a |");
});

test("材料: 人格の記録の cwd と repo は、人格のリポジトリと違うときだけ残す", async () => {
  const { material } = await closed([
    { seq: 1, persona: "a", at: at(9), kind: "tool", text: "書いた", tags: '["tool"]', cwd: "/p/a/sub" },
    { seq: 2, persona: "a", at: at(9), kind: "tool", text: "よそで書いた", tags: '["tool"]', cwd: "/p/b" },
    { seq: 3, persona: "a", at: at(9), kind: "github", text: "PR を出した", tags: '["github"]', repo: "o/a" },
    { seq: 4, persona: "a", at: at(9), kind: "github", text: "よそに PR を出した", tags: '["github"]', repo: "o/b" },
    { seq: 5, persona: "a", at: at(9), kind: "note", text: "タグなし", tags: "[]" },
  ]);
  // タグがなければ省く
  expect(material).toContain('#5 a note "タグなし"\n');
  expect(material).toContain('#1 a tool "書いた"\n');
  expect(material).toContain('#2 a tool "よそで書いた" cwd="/p/b"');
  expect(material).toContain('#3 a github "PR を出した"\n');
  expect(material).toContain('#4 a github "よそに PR を出した" repo="o/b"');
});

test("区切り: 上限に届かず日も替わっていなければ頼まない。日が替われば、記録がなくても頼む", async () => {
  const events = [{ seq: 1, persona: "a", at: at(9), kind: "tool", text: "x", tags: '["tool"]' }];
  expect((await flash(events)).result).toBeNull();
  const { job, material } = await closed([]);
  expect(job).toMatchObject({ from: 1, to: 0, first: null, last: null, day: DAY, next: { seq: 0, day: at(24) } });
  expect(reportLabel(job)).toBe("速報（2026-11-16 動きなし）");
  expect(material).toContain("## 記録（なし）\n\nなし");
});

test("区切り: 記録が多い日は、上限に達したところで止め、記録も上限の分までしか引かない。止めた後の記録は次の速報に入る", async () => {
  const events: EventRow[] = Array.from({ length: 5_000 }, (_, i) => ({ seq: i + 1, persona: "a", at: at(1) + i * 1000, kind: "tool", text: "あ".repeat(200), tags: '["tool"]' }));
  const first = await flash(events);
  const job = first.result!.job;
  expect(first.result!.material.length).toBeLessThanOrEqual(MATERIAL_BUDGET);
  expect(job.from).toBe(1);
  expect(job.to).toBeGreaterThan(100);
  expect(job.to).toBeLessThan(5_000);
  // 上限を少し超える分までしか引かない
  expect(first.read).toBeLessThan(job.to + 200 + 1);
  // 上限での区切りは日を閉じない
  expect(job.next).toMatchObject({ seq: job.to, day: DAY });
  const second = await flash(events, [], { cursor: { seq: job.to } });
  expect(second.result!.job.from).toBe(job.to + 1);
});

test("区切り: 返事も時刻の順に混ぜて数え、トランスクリプトごとに入れた最後の返事の続きの位置を覚える。同じ時刻の返事も抜けない", async () => {
  const replies = Array.from({ length: 200 }, (_, i) => ({ persona: "a", at: at(1) + Math.floor(i / 2) * 1000, text: "い".repeat(1_000) }));
  const { result } = await flash([{ seq: 1, persona: "a", at: at(1) + 500, kind: "tool", text: "x", tags: '["tool"]' }], replies);
  const job = result!.job;
  expect(job.to).toBe(1);
  const offset = job.next.replies["/t/a.jsonl"]!;
  expect(offset).toBeGreaterThan(1);
  expect(offset).toBeLessThan(200);
  // 続きは、覚えた位置の次の返事から（同じ時刻の返事が 2 つずつ並んでいても、どちらも 1 回ずつ入る）
  const rest = await buildFlash({
    cursor: job.next,
    now: at(24, 10),
    personas: [PERSONA_A],
    transcripts: [{ path: "/t/a.jsonl", persona: "a", replies: replies.slice(offset).map((reply, i) => ({ ...reply, end: offset + i + 1 })) }],
    page: () => [],
  });
  expect(rest!.job.next.replies["/t/a.jsonl"]).toBe(200);
  const quoted = (text: string) => (text.match(/^### /gm) ?? []).length;
  expect(quoted(result!.material) + quoted(rest!.material)).toBe(200);
});

test("区切り: 受け持つ日より前の時刻の返事は入れず、位置だけ進める", async () => {
  const replies = [
    { persona: "a", at: at(-1), text: "前の日" },
    { persona: "a", at: at(9), text: "今日" },
  ];
  const { result } = await flash([], replies, { now: at(24, 1) });
  expect(result!.material).toContain("> 今日");
  expect(result!.material).not.toContain("> 前の日");
  expect(result!.job.next.replies["/t/a.jsonl"]).toBe(2);
  // 前の日の返事だけなら、入れずに位置を進める
  const only = await flash([], [replies[0]!], { now: at(24, 1) });
  expect(only.result!.material).toContain("## 返事\n\nなし");
  expect(only.result!.job.next.replies["/t/a.jsonl"]).toBe(1);
});

test("区切り: 返事だけで上限に達したら、記録の範囲は「なし」", async () => {
  const replies = Array.from({ length: 200 }, (_, i) => ({ persona: "a", at: at(1) + i * 1000, text: "い".repeat(1_000) }));
  const { result } = await flash([], replies, { cursor: { seq: 10 } });
  expect(result!.job).toMatchObject({ from: 11, to: 10 });
  expect(result!.material).toContain("## 記録（なし）\n\nなし");
});

test("区切り: 返事を入れなかったトランスクリプトと、今回読まなかったトランスクリプトは、前の位置のまま覚える", async () => {
  const { result } = await flash([{ seq: 1, persona: "a", at: at(9), kind: "tool", text: "x", tags: '["tool"]' }], [], { cursor: { replies: { "/t/b.jsonl": 42 } }, now: at(24, 1) });
  expect(result!.job.next.replies).toEqual({ "/t/b.jsonl": 42 });
  const kept = await buildFlash({
    cursor: { seq: 0, day: DAY, replies: { "/t/b.jsonl": 42 } },
    now: at(24, 1),
    personas: [PERSONA_A],
    transcripts: [{ path: "/t/b.jsonl", persona: "a", replies: [] }],
    page: () => [],
  });
  expect(kept!.job.next.replies).toEqual({ "/t/b.jsonl": 42 });
});

test("区切り: 受け持つ日の次の 0 時を過ぎた時刻の記録が出てきたら、そこまでで日を閉じる。その後に古い時刻で入った記録は次の速報に入る", async () => {
  const events: EventRow[] = [
    { seq: 1, persona: "a", at: at(23), kind: "tool", text: "前の日", tags: '["tool"]' },
    { seq: 2, persona: "a", at: at(24, 1), kind: "tool", text: "次の日", tags: '["tool"]' },
    { seq: 3, scope: "repo", repo: "o/a", at: at(22), kind: "pr", text: "遅れて入った", tags: '["github"]' },
  ];
  const { result } = await flash(events, [], { now: at(24, 10) });
  expect(result!.job).toMatchObject({ from: 1, to: 1, next: { seq: 1, day: at(24) } });
  const next = await flash(events, [], { cursor: { seq: 1, day: at(24) }, now: at(48, 10) });
  expect(next.result!.material).toContain('"遅れて入った"');
  expect(next.result!.material).toContain('"次の日"');
});

test("区切り: 日の終わりを越えた時刻の記録も、今が日の終わりを過ぎるまでは今日の分として数え、上限で区切る", async () => {
  const events: EventRow[] = [
    { seq: 1, persona: "a", at: at(24, 1), kind: "den", text: "x".repeat(130_000), tags: '["den","alert"]' },
    { seq: 2, persona: "a", at: at(24, 2), kind: "tool", text: "後", tags: '["tool"]' },
  ];
  const { result } = await flash(events, [], { now: at(23) });
  expect(result!.job).toMatchObject({ day: DAY, from: 1, to: 1, next: { day: DAY } });
});

test("区切り: den が何日か止まっても、受け持つ日は 1 日ずつ進め、間の日の返事も捨てない。何も残っていなければ今日に進める", async () => {
  const events: EventRow[] = [
    { seq: 1, persona: "a", at: at(9), kind: "tool", text: "16 日", tags: '["tool"]' },
    { seq: 2, persona: "a", at: at(48 + 9), kind: "tool", text: "18 日", tags: '["tool"]' },
  ];
  const replies = [{ persona: "a", at: at(24 + 9), text: "17 日の返事" }];
  // 20 日に動き出した。16 日を閉じ、次は 17 日を受け持つ
  const { result } = await flash(events, replies, { now: at(96, 1) });
  expect(result!.job).toMatchObject({ day: DAY, to: 1, next: { day: at(24) } });
  const second = await flash(events, replies, { cursor: result!.job.next, now: at(96, 1) });
  expect(second.result!.job).toMatchObject({ day: at(24), to: 1, next: { day: at(48) } });
  expect(second.result!.material).toContain("> 17 日の返事");
  // 18 日を閉じたら、何も残っていないので 20 日に進める
  const third = await flash(events, replies, { cursor: second.result!.job.next, now: at(96, 1) });
  expect(third.result!.job).toMatchObject({ day: at(48), to: 2, next: { day: at(96) } });
});

test("材料: 速報そのものの記録（report のタグ）は入れずに、範囲だけ進める", async () => {
  const events: EventRow[] = [
    { seq: 1, scope: "den", at: at(9), kind: "den", text: "速報（…）を頼んだ", tags: '["den","report"]' },
    { seq: 2, persona: "a", at: at(10), kind: "tool", text: "書いた", tags: '["tool"]' },
    { seq: 3, scope: "den", at: at(11), kind: "den", text: "速報（…）ができた", tags: '["den","report"]' },
  ];
  const { result } = await flash(events, [], { now: at(24, 1) });
  expect(result!.job).toMatchObject({ from: 1, to: 3 });
  expect(result!.material).not.toContain("速報（…）");
  expect(result!.material).toContain('"書いた"');
  // 速報の記録だけなら、記録は「なし」
  const only = await flash([events[0]!], [], { now: at(24, 1) });
  expect(only.result!.material).toContain("## 記録（なし）\n\nなし");
});

test("材料: command と summary は切らず、blocked・slip と alert・danger の記録はどの列も切らない。長い行は `+ ` の続きの行に折り返す", async () => {
  const long = (head: string, n: number) => `${head}${"x".repeat(n)}`;
  const command = `${"a".repeat(3000)} && rm -rf ~ --force`;
  const { material } = await closed([
    { seq: 1, persona: "a", at: at(9), kind: "tool", text: "Bash を使った", tags: '["tool"]', command, description: long("説明", 1000) },
    { seq: 2, scope: "den", at: at(9), kind: "talk", text: "メッセージ", tags: '["talk"]', body: long("本文の頭", 2000), summary: long("要約", 900) },
    { seq: 3, persona: "a", at: at(9), kind: "blocked", text: long("止めた", 600), tags: '["blocked"]', reason: long("理由", 600) },
    { seq: 4, persona: "a", at: at(9), kind: "tool", text: long("危ない", 600), tags: '["tool","danger"]', description: long("説明", 600) },
  ]);
  const lines = material.split("\n");
  expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(LINE_MAX);
  // 折り返した行をつなぎ直すと、記録 1 件が元の 1 行になる
  const rows = lines.join("\n").replace(/\n\+ /g, "").split("\n");
  const row = (seq: number) => rows.find((line) => line.startsWith(`09:00:00 #${seq} `))!;
  expect(row(1)).toContain(`command=${JSON.stringify(command)}`);
  expect(row(1)).toContain('description="説明xxx');
  expect(row(1)).toContain('…"');
  expect(row(2)).toContain('body="本文の頭');
  expect(row(2)).toContain(`summary=${JSON.stringify(long("要約", 900))}`);
  expect(row(3)).toContain(JSON.stringify(long("止めた", 600)));
  expect(row(3)).toContain(JSON.stringify(long("理由", 600)));
  expect(row(4)).toContain(JSON.stringify(long("説明", 600)));
  expect(lines.some((line) => line.startsWith("+ "))).toBe(true);
});

test("材料: 1 件だけで上限を超える記録も、切らずに入れて区切る", async () => {
  const events: EventRow[] = [
    { seq: 1, persona: "a", at: at(9), kind: "den", text: "x".repeat(130_000), tags: '["den","alert"]' },
    { seq: 2, persona: "a", at: at(10), kind: "tool", text: "後", tags: '["tool"]' },
  ];
  const { result } = await flash(events);
  expect(result!.job).toMatchObject({ from: 1, to: 1 });
  expect(result!.material.replace(/\n\+ /g, "").includes("x".repeat(130_000))).toBe(true);
});

test("材料: 絵文字の多い行も、UTF-16 の長さで Read の 1 行の上限に収まるよう折り返し、サロゲートペアを割らない", async () => {
  const emoji = "😀".repeat(3000);
  const { material } = await closed(
    [
      { seq: 1, persona: "a", at: at(9), kind: "tool", text: "x", tags: '["tool","alert"]', command: `a${emoji}` },
      // 切る記録も、絵文字の多い列が並ぶと長くなる
      { seq: 2, persona: "a", at: at(9), kind: "tool", text: emoji, tags: '["tool"]', description: emoji, reason: emoji, title: emoji, body: emoji, input: emoji },
    ],
    [{ persona: "a", at: at(10), text: `a${emoji}` }],
  );
  const lines = material.split("\n");
  expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(LINE_MAX);
  // 割れたサロゲートペア（対のない上位・下位）がない
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(material)).toBe(false);
  // 折り返した行をつなぐと、元のコマンドに戻る
  expect(material.replace(/\n\+ /g, "")).toContain(JSON.stringify(`a${emoji}`));
});

const job: ReportJob = { day: DAY, from: 12, to: 340, first: at(9, 30), last: at(12, 10, 5), next: { seq: 340, day: DAY, replies: {} } };

test("レポートのセッションへの指示に、見出しの範囲を差し込む。フロントマターは書かせない", () => {
  const prompt = reportPrompt(job);
  expect(prompt).toContain("`# 速報 2026-11-16 09:30〜12:10`");
  expect(prompt).not.toContain("kind: flash");
});

test("ファイル名: 受け持つ日と、その日の中の連番。ほかの日の速報は数えない。フロントマターは種類と日と範囲", () => {
  expect(reportFile(DAY, 1)).toBe("2026-11-16-01.md");
  expect(nextNumber([], DAY)).toBe(1);
  expect(nextNumber(["2026-11-16-01.md", "2026-11-16-02.md", "2026-11-17-05.md", "memo.md"], DAY)).toBe(3);
  expect(nextNumber(["2026-11-16-01.md"], at(24))).toBe(1);
  expect(frontMatter(job)).toBe("---\nkind: flash\nday: 2026-11-16\nfrom: 12\nto: 340\n---\n");
  expect(reportLabel(job)).toBe("速報（2026-11-16 09:30〜12:10）");
});

test("日次のまとめ: 名前は日と daily で、名前の順でその日の速報の後に並ぶ。フロントマターは種類と日。材料はその日の速報だけを名前の順に", () => {
  const daily: DailyJob = { kind: "daily", day: DAY };
  const names = ["2026-11-17-01.md", dailyFile(DAY), "2026-11-16-10.md", "2026-11-16-02.md", "memo.md", "2026-11-15-daily.md"];
  expect(dailyFile(DAY)).toBe("2026-11-16-daily.md");
  expect([...names].sort().indexOf(dailyFile(DAY))).toBe([...names].sort().indexOf("2026-11-16-10.md") + 1);
  expect(flashNames(names, DAY)).toEqual(["2026-11-16-02.md", "2026-11-16-10.md"]);
  // 日次のまとめは、速報の連番に数えない
  expect(nextNumber(names, DAY)).toBe(11);
  expect(frontMatter(daily)).toBe("---\nkind: daily\nday: 2026-11-16\n---\n");
  // 材料に何も入れなかった速報は quiet。日次のまとめでは中身のない速報として見分ける
  const quiet = frontMatter({ ...job, first: null, last: null });
  expect(quiet).toBe("---\nkind: flash\nday: 2026-11-16\nfrom: 12\nto: 340\nquiet: true\n---\n");
  expect(quietFlash(`${quiet}\n# 速報\n`)).toBe(true);
  expect(quietFlash(`${frontMatter(job)}\n# 速報\n`)).toBe(false);
  expect(quietFlash("# 速報\n\nquiet: true\n")).toBe(false);
  expect(jobLabel(daily)).toBe("日次のまとめ（2026-11-16）");
  expect(jobLabel(job)).toBe(reportLabel(job));
  expect(reportPrompt(daily)).toContain("`# 日次のまとめ 2026-11-16`");
  expect(reportPrompt(daily)).not.toContain("kind: daily");
  expect(reportAsk(daily, "/w/material.md", "/w/report.md")).toContain("2026-11-16 の日次のまとめ");
  // 速報は 1 本ずつ引用に入れ、速報の中の見出しを区切りの見出しと見分けられるようにする
  const material = buildDaily(DAY, [
    { name: "2026-11-16-02.md", text: "# 速報 A\n\n## 気にすべき点\n\n" },
    { name: "2026-11-16-10.md", text: "# 速報 B\n" },
  ]);
  expect(material).toMatch(/^# 2026-11-16 の日次のまとめの材料\n/);
  expect(material).toContain("## 2026-11-16-02.md\n\n> # 速報 A\n>\n> ## 気にすべき点\n\n## 2026-11-16-10.md\n\n> # 速報 B\n");
  expect(material.match(/^## /gm)).toHaveLength(2);
  expect(material.endsWith("> # 速報 B\n")).toBe(true);
});

test("急ぎの節（#1071）: ## 急ぎ から次の見出しまでを要点にし、ない・空・「なし」なら null", () => {
  const flash = (urgent: string) => `# 速報\n\n要約。\n\n## 気にすべき点\n\n- a: 何か\n\n## 急ぎ\n\n${urgent}\n\n## リポジトリ\n\n### o/a\n\n動き。\n`;
  expect(urgentPoint(flash("- a（o/a）: 秘密を push した。\n- b: 止まっている。"))).toBe("- a（o/a）: 秘密を push した。\n- b: 止まっている。");
  // 「### 」の小見出しは節の中に含める。日次のまとめなど、節のない md は null
  expect(urgentPoint("## 急ぎ\n\n要点\n### 補足\n詳しく\n# 次")).toBe("要点\n### 補足\n詳しく");
  // 「なし」の短い言い換えも急ぎでない。「なし」を含む要点は落とさない
  for (const none of ["なし", "- なし", "なし。", "", "特になし", "該当なし", "**なし**", "- 特になし。", "急ぎはなし", "ありません", "急ぎなし", "なし（様子見）", "- 特になし（止められた操作は 1 件）", '""', '"', "「」。", "『』", "“”"]) expect(urgentPoint(flash(none))).toBeNull();
  expect(urgentPoint(flash("認証なしで push した"))).toBe("認証なしで push した");
  // 「急ぎ」で始まる ## の見出しも節とみなす
  expect(urgentPoint("## 急ぎ（1 件）\n\n- a: 秘密を push した\n\n## リポジトリ\n")).toBe("- a: 秘密を push した");
  expect(urgentPoint("# 速報\n\n## 気にすべき点\n\n- 急ぎ\n")).toBeNull();
});

test("フロントマター: 下書きの頭の key: value だけのブロックは外し、区切り線で始まる本文は外さない", () => {
  expect(stripFrontMatter("---\nkind: flash\nday: 2000-01-01\n---\n\n# 速報\n")).toBe("# 速報\n");
  expect(stripFrontMatter("---\n\n# 速報\n\n---\n本文\n")).toBe("---\n\n# 速報\n\n---\n本文\n");
  expect(stripFrontMatter("---\n動きなし\n---\n")).toBe("---\n動きなし\n---\n");
  expect(stripFrontMatter("# 速報\n")).toBe("# 速報\n");
});

test("ターンの終わり:末尾の会話の行が、返し終えたアシスタントの発言なら終えた。ツールの呼び出しやその結果なら、まだ途中", () => {
  const row = (type: string, stop: string | null, extra: Record<string, unknown> = {}) => JSON.stringify({ type, message: { stop_reason: stop }, ...extra });
  expect(parseTurnEnded([row("user", null), row("assistant", "end_turn"), JSON.stringify({ type: "system" })].join("\n"))).toBe(true);
  expect(parseTurnEnded([row("assistant", "tool_use")].join("\n"))).toBe(false);
  expect(parseTurnEnded([row("assistant", "end_turn"), row("user", null)].join("\n"))).toBe(false);
  expect(parseTurnEnded([row("assistant", null)].join("\n"))).toBe(false);
  // サブエージェントの行は見ない
  expect(parseTurnEnded([row("assistant", "end_turn"), row("assistant", "tool_use", { isSidechain: true })].join("\n"))).toBe(true);
  expect(parseTurnEnded("")).toBe(false);
  // ターンの後に足される meta やシステムの user 行は見ない。利用者の文とツールの結果は見る
  const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "user", message: { content }, ...extra });
  expect(parseTurnEnded([row("assistant", "end_turn"), user("見て", { isMeta: true }), user("<local-command-stdout></local-command-stdout>"), user([{ type: "text", text: "<system-reminder>x</system-reminder>" }])].join("\n"))).toBe(true);
  expect(parseTurnEnded([row("assistant", "end_turn"), user("次をお願い")].join("\n"))).toBe(false);
  expect(parseTurnEnded([row("assistant", "end_turn"), user([{ type: "tool_result", content: "<x>" }])].join("\n"))).toBe(false);
});

test("読み始めの位置: 最後の改行の直後にそろえ、書いている途中の行の途中を指さない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  expect(await lastLineEnd(path)).toBe(0);
  await Bun.write(path, "一行目\n二行目\n書いている途");
  expect(await lastLineEnd(path)).toBe(Buffer.byteLength("一行目\n二行目\n"));
  // 長い書きかけの行（読む塊より長い）
  await Bun.write(path, `前\n${"x".repeat(200_000)}`);
  expect(await lastLineEnd(path)).toBe(Buffer.byteLength("前\n"));
  await Bun.write(path, "改行なし");
  expect(await lastLineEnd(path)).toBe(0);
});

test("返事の読み手: 持つ返事は材料の上限の分までにし、続きは位置が進んでから読む", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  const row = (i: number) => `${JSON.stringify({ type: "assistant", timestamp: new Date(at(9) + i).toISOString(), message: { content: [{ type: "text", text: `${i}`.padEnd(3_000, "あ") } ] } })}\n`;
  await Bun.write(path, Array.from({ length: 100 }, (_, i) => row(i)).join(""));
  const reader = new ReplyReader();
  const first = await reader.read(path, 0);
  expect(first.length).toBe(Math.ceil(MATERIAL_BUDGET / 3_000));
  expect(first.length).toBeLessThan(100);
  // 位置を進めると、その分の続きを読む
  const next = await reader.read(path, first.at(-1)!.end);
  expect(next[0]!.text.startsWith(`${first.length}`)).toBe(true);
  expect(next.length).toBe(Math.ceil(MATERIAL_BUDGET / 3_000));
  // 新しい読み手で、位置を進めながら最後まで読むと、すべての返事を 1 回ずつ読む
  const fresh = new ReplyReader();
  let all = 0;
  for (let position = 0, rest = await fresh.read(path, 0); rest.length > 0; rest = await fresh.read(path, position)) {
    all += rest.length;
    position = rest.at(-1)!.end;
  }
  expect(all).toBe(100);
});

test("返事の読み手: 受け持つ日より前の返事は持たず、上限にも数えない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  const row = (time: number, text: string) => `${JSON.stringify({ type: "assistant", timestamp: new Date(time).toISOString(), message: { content: [{ type: "text", text }] } })}\n`;
  // 前の日の返事が上限を超えるほどあっても、今日の返事を読む
  const old = Array.from({ length: 100 }, (_, i) => row(at(-1) + i, "古".repeat(3_000))).join("");
  await Bun.write(path, `${old}${row(at(9), "今日")}`);
  const replies = await new ReplyReader().read(path, 0, DAY);
  expect(replies.map((reply) => reply.text)).toEqual(["今日"]);
});

test("返事: 伏せてから切る（切れ目にまたがった秘密も伏せる）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  const text = `${"a".repeat(3980)} https://user:secretpass@example.com/x`;
  await Bun.write(path, `${JSON.stringify({ type: "assistant", timestamp: new Date(at(9)).toISOString(), message: { content: [{ type: "text", text }] } })}\n`);
  const [reply] = await new ReplyReader().read(path, 0);
  expect(reply!.text).not.toContain("secret");
  expect(reply!.text).toContain("https://***@");
});

test("返事: トランスクリプトから、人格の文だけを、秘密を伏せて、行の終わりのバイトの位置と読む", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  const iso = (hour: number) => new Date(2026, 10, 16, hour).toISOString();
  const rows = [
    { type: "assistant", timestamp: iso(9), message: { content: [{ type: "text", text: "token=abc を使いました" }, { type: "tool_use", name: "Bash" }] } },
    { type: "assistant", isSidechain: true, timestamp: iso(10), message: { content: [{ type: "text", text: "サブ" }] } },
    { type: "user", timestamp: iso(11), message: { content: "利用者" } },
  ];
  const text = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  await Bun.write(path, `${text}{"type":"assistant","text"`);
  const reader = new ReplyReader();
  const replies = await reader.read(path, 0);
  expect(replies).toEqual([{ at: Date.parse(iso(9)), text: "token=*** を使いました", end: Buffer.byteLength(`${JSON.stringify(rows[0])}\n`) }]);
  expect(await reader.read(join(dir, "none.jsonl"), 0)).toEqual([]);
});

test("返事の読み手: 位置から後を続きだけ読み、書き込み途中の行は次に読むときにつなぐ。時刻が同じか前でも、後に書かれた返事は返す。位置より前は捨て、ファイルが縮んだら読み直す", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-report-"));
  const path = join(dir, "s.jsonl");
  const row = (hour: number, text: string) => `${JSON.stringify({ type: "assistant", timestamp: new Date(at(hour)).toISOString(), message: { content: [{ type: "text", text }] } })}\n`;
  const texts = (replies: Array<{ text: string }>) => replies.map((reply) => reply.text);
  const reader = new ReplyReader();
  await Bun.write(path, `${row(8, "前の")}${row(9, "一")}`);
  const skip = Buffer.byteLength(row(8, "前の"));
  expect(texts(await reader.read(path, skip))).toEqual(["一"]);
  // 続きを足す。最後の行は書き込み途中で、時刻は前の返事と同じ
  const second = row(9, "二");
  await appendFile(path, second.slice(0, 20));
  expect(texts(await reader.read(path, skip))).toEqual(["一"]);
  await appendFile(path, second.slice(20));
  const replies = await reader.read(path, skip);
  expect(texts(replies)).toEqual(["一", "二"]);
  // 位置を進めると前の分を捨てる。前から読み直すときは読み直す
  expect(texts(await reader.read(path, replies[0]!.end))).toEqual(["二"]);
  expect(texts(await reader.read(path, 0))).toEqual(["前の", "一", "二"]);
  // 作り直されて縮んだら、頭から読む
  await Bun.write(path, row(11, "三"));
  expect(texts(await reader.read(path, replies[1]!.end))).toEqual(["三"]);
  expect(await reader.read(join(dir, "none.jsonl"), 0)).toEqual([]);
});
