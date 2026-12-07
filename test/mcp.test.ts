import { expect, test } from "bun:test";
import { DenError } from "../src/errors.ts";
import type { Manager } from "../src/manager.ts";
import { handleMcp, type McpLog } from "../src/mcp.ts";
import { PANEL_TOOLS } from "../src/tools.ts";

const manager = {
  daemon: () => ({ ok: true, max_online: 10 }),
  list: async () => [{ id: "a" }],
  get: async (id: string, query?: unknown) => (query === undefined ? { id } : { id, query }),
  eventsOf: async (id: string, query: unknown) => ({ id, query, only: true }),
  turnOn: async () => {
    throw new DenError("slots_full", "枠が一杯です");
  },
  retire: async (id: string) => ({ id, retired: true }),
  setLater: async (repo: string, issue: unknown, later: unknown) => ({ repo, issue, later }),
  setActive: async (id: string, issue: unknown, active: unknown) => ({ id, issue, active }),
  queueIssue: async (id: string, issue: unknown, position: unknown) => ({ id, issue, position }),
  unqueueIssue: async (id: string, issue: unknown) => ({ id, issue }),
  split: async (repo: string, name: string, brief: string, from: string | null, group?: string | null) =>
    group === undefined ? { repo, name, brief, from } : { repo, name, brief, from, group },
  recordFindings: async (repo: string, issue: unknown) => ({ repo, issue, findings: [], findings_rev: 1 }),
  setFinding: async (repo: string, finding: unknown) => ({ repo, finding, findings_rev: 2 }),
} as unknown as Manager;

const rpc = (method: string, params?: unknown, headers: Record<string, string> = {}, id: unknown = 1) =>
  handleMcp(manager, new Request("http://den/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }));

const result = async (response: Response) => ((await response.json()) as { result: any }).result;

test("initialize は対応するバージョンを返し、知らないバージョンには最新を返す", async () => {
  expect((await result(await rpc("initialize", { protocolVersion: "2025-06-18" }))).protocolVersion).toBe("2025-06-18");
  expect((await result(await rpc("initialize", { protocolVersion: "1999-01-01" }))).protocolVersion).toBe("2025-11-25");
});

test("initialize は instructions に人格すべての話し方・メッセージ・レビューの指摘の扱いのルールを返す", async () => {
  const { instructions } = await result(await rpc("initialize", { protocolVersion: "2025-11-25" }));
  expect(typeof instructions).toBe("string");
  expect(instructions.startsWith("den が起動した人格として動くときの、話し方とメッセージの扱いの指示:")).toBe(true);
  for (const rule of [
    "届いた・まだ読まれていない、といった送信のステータスを利用者に書かない",
    "拒否された・ブロックされたという通知が来たときだけ",
    "その内容の要約や「〇〇から△△を頼まれました」という前置きを書かない",
    "自分がしたことと、決めてほしいことだけにする",
    "コンソールと同じ呼び名（メインは `<表示名>`、担当は `<表示名>/<担当名>`）を使う",
    "選択肢には 1. 2. 3. と番号を付ける",
    "「（おすすめ）」のようなバッジを付けない",
    "「番号で選んでください。」のような決まり文句の締めを付けない",
    "引き継いだこと（「引き継ぎを読みました」「前のセッションでは」など）を口に出さない",
    "利用者が使っている言葉で話す",
    "レビューの指摘の扱いの指示:",
    "先に ToolSearch で `record_findings`・`list_findings`・`set_finding` を読み込む",
    "チャットに並べる前に `record_findings` で残し、採用・見送り（理由を添える）を `set_finding` で付ける",
    "`#<PR>-<記号>`（`#570-b`。PR のない回の指摘は `#<issue>-<記号>`）で指す",
    "修正されたのを確かめたら `fixed` にする",
    "マージする前に `list_findings` で「未定」（`open`）が残っていないかを確かめ",
    "修正する件数と見送る件数、仕様の向きに関わる指摘、特筆することだけを書く",
    "利用者への質問・承認・連絡の扱いの指示:",
    "`ask_question` の `kind` で種類を選ぶ",
    "利用者の承認を待って進める件は、承認で登録する。チャットで話している最中でも、必ず登録する",
    "チャットで承認をもらったら、`record_answer` に `choice` 1 を付けて答え済みにする",
    "チャットで断られたら、`withdraw_question` で理由を添えて取り下げ、その件は進めない",
    "コンソールで質問か承認を取り下げられたら、チャットで答えをもらっていればそれに従い、もらっていなければその件は進めず、利用者から話があるまで待つ",
    "利用者に必ず見てほしいこと（手を止めた理由、利用者の作業が要ることなど）は、連絡で登録する",
    "聞く前に `list_my_questions` で答えを待つ自分の質問を見る",
    "`ask_question` に番号（`#q12`）を付けて文と選択肢（勧める案を残すなら `recommend` も）を更新する",
    "登録するのは、返事がないと手を止める質問だけ",
    "その場で返事が来る質問は登録しない",
    "その場で返事が来ないまま話がほかへ移ったら、そこで登録する",
    "初めて聞くときだけ、チャットにも番号付きで書く（「#q2: …」と選択肢）",
    "チャットで聞いた質問は、答えがないまま次の返事を書くときに `ask_question` で登録し、その返事からはチャットに書かない（文を変えて聞き直すときも同じ）",
    "`record_answer` で答えの要約を付けて答え済みにする",
    "最後にチャットで聞いた質問の答えとみなす",
    "最後の質問の答えとして読めないときだけ、番号で聞き返す",
    "返事を書く前に、毎回 `list_my_questions` で答えを待つ自分の質問を見て",
    "`withdraw_question` で理由を添えて取り下げる",
    "自分の失敗の扱いの指示:",
    "ToolSearch で `record_slip` を読み込み、何をしたかを 1 文で残す",
  ]) {
    expect(instructions).toContain(rule);
  }
  // コンソールで答えてもらう前提で、チャットに書かないルール（#604）は、初めて聞くときにチャットにも書くルールに替えた（#610）
  expect(instructions).not.toContain("登録した質問をチャットで付け直さない");
  // 聞き直しの扱いが読み取れない書き方は、答えがないまま次の返事を書くときに登録するルールに替えた（#626）
  expect(instructions).not.toContain("聞き直しのときと、ほかの話の返事では、チャットに書かない");
  // 勧める案は、登録する質問に recommend で付ける（#621）。チャットでは選択肢にバッジを付けず、地の文で添える
  expect(instructions).toContain("勧める案があれば、`ask_question` の `recommend` にその選択肢の番号を 1 つ付ける");
  expect(instructions).toContain("地の文で勧める案を添える");
});

test("通知には 202 を返す", async () => {
  const response = await handleMcp(manager, new Request("http://den/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }));
  expect(response.status).toBe(202);
});

test("人格が会話で使う 24 のツールと、サポートが使うリポジトリの 5 つのツールを公開する。どれも説明に「コンソールの内部用」を持たない", async () => {
  const { tools } = await result(await rpc("tools/list"));
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
    "list_personas",
    "get_persona",
    "turn_on",
    "turn_off",
    "retire",
    "split",
    "set_later",
    "list_flagged_digests",
    "list_findings",
    "set_active",
    "queue_issue",
    "unqueue_issue",
    "record_findings",
    "set_finding",
    "ask_question",
    "list_my_questions",
    "record_answer",
    "withdraw_question",
    "record_slip",
    "save_diary",
    "open_small_meeting",
    "finish_meeting",
    "remove_memory",
    "write_shared_memory",
    "propose_core_rule",
    "list_repos",
    "add_repo",
    "preview_scan",
    "edit_repo",
    "clone_repo",
  ]);
  for (const tool of tools) expect(tool.description).not.toContain("コンソールの内部用");
});

test("log.call に呼び出しの名前を入れる。MCP に出さないツールと知らない method は ?", async () => {
  const call = async (method: string, params: object = {}) => {
    const log: McpLog = {};
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    await handleMcp(manager, new Request("http://den/mcp", { method: "POST", body }), log);
    return log;
  };
  expect(await call("tools/call", { name: "list_personas", arguments: {} })).toEqual({ call: "tools/call list_personas" });
  expect(await call("tools/call", { name: "list_timeline", arguments: {} })).toEqual({ call: "tools/call ?" });
  expect(await call("tools/call", { name: "nope" })).toEqual({ call: "tools/call ?" });
  expect(await call("resources/list")).toEqual({ call: "resources/list" });
  expect(await call("evil\nmethod")).toEqual({ call: "?" });
});

test("set_later は会話からも呼ぶ書き込みのツール。repo、issue、later を渡す", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const tool = tools.find((row: { name: string }) => row.name === "set_later");
  expect(tool.description).toContain("人格が作成した issue は最初から Ready。利用者に「要検討」と言われたときに later: true で付ける。利用者が Ready にすると言ったら later: false で解除する。自分の判断では解除しない");
  expect(tool.description).toContain("「外から」の issue は読まず、手を出さない。コンソールで受け入れると Ready になる");
  expect(tool.annotations).toBeUndefined();
  expect(tool.inputSchema.required).toEqual(["repo", "issue", "later"]);
  const value = await result(await rpc("tools/call", { name: "set_later", arguments: { repo: "a", issue: 7, later: true } }));
  expect(value.structuredContent).toEqual({ repo: "a", issue: 7, later: true });
  expect((await result(await rpc("tools/call", { name: "set_later", arguments: { issue: 7, later: true } }))).isError).toBe(true);
  expect(PANEL_TOOLS.map((row) => row.name)).toContain("set_later");
});

test("質問のツールの説明は、初めて聞くときだけチャットにも書き、返事を書く前に毎回見直すルールに合う（#610）", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const of = (name: string) => tools.find((row: { name: string }) => row.name === name);
  expect(of("ask_question").description).toContain("初めて聞くときだけ、チャットにも番号付きで書く");
  // 答えがないまま次の返事を書くときに登録し、その返事からはチャットに付け直さない（#626）
  expect(of("ask_question").description).toContain("チャットで聞いた質問は、答えがないまま次の返事を書くときに ask_question で登録し、その返事からはチャットに書かない（文を変えて聞き直すときも同じ）");
  expect(of("ask_question").description).not.toContain("登録した質問をチャットで付け直さない");
  expect(of("list_my_questions").description).toContain("利用者に聞く前と、返事を書く前に毎回呼ぶ");
  expect(of("record_answer").description).toContain("チャットで答えをもらったか、話の流れで答えが出た自分の質問を答え済みにし");
});

test("指摘のツールの説明に使い方のルールを書く。record_findings・set_finding は会話だけ、list_findings はコンソールにも出す", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const of = (name: string) => tools.find((row: { name: string }) => row.name === name);
  for (const name of ["record_findings", "list_findings"]) {
    expect(of(name).description).toContain("レビューの指摘はチャットに並べず");
    expect(of(name).description).toContain("仕様の向きに関わる指摘と特筆することだけ");
    expect(of(name).description).toContain("利用者がチャットで言った指摘も記録する");
  }
  for (const name of ["record_findings", "set_finding", "list_findings"]) {
    expect(of(name).description).toContain("修正した PR を読み直して修正されていることを確かめてから付ける");
  }
  const item = of("record_findings").inputSchema.properties.findings.items.properties;
  expect([item.summary.maxLength, item.scene.maxLength, item.source_name.maxLength]).toEqual([300, 2000, 2000]);
  expect(of("set_finding").inputSchema.properties.reason.maxLength).toBe(2000);
  expect(of("list_findings").annotations).toEqual({ readOnlyHint: true });
  expect(of("record_findings").inputSchema.required).toEqual(["repo", "issue", "findings"]);
  expect(of("set_finding").inputSchema.required).toEqual(["repo", "finding", "state"]);
  expect(of("set_finding").inputSchema.properties.issue).toBeUndefined();
  expect(PANEL_TOOLS.map((row) => row.name)).toContain("list_findings");
  expect(PANEL_TOOLS.map((row) => row.name)).not.toContain("record_findings");
  expect(PANEL_TOOLS.map((row) => row.name)).not.toContain("set_finding");
});

test("record_findings・set_finding の結果は、返す値はそのままに、利用者への返事に書く範囲の一文を reply_note に添える（#1040）", async () => {
  const note = "利用者への返事には、修正する件数と見送る件数、仕様の向きに関わる指摘、特筆することだけを書く。指摘を 1 件ずつ並べない。";
  const recorded = await result(await rpc("tools/call", { name: "record_findings", arguments: { repo: "a", issue: 7, findings: [] } }));
  expect(recorded.structuredContent).toEqual({ repo: "a", issue: 7, findings: [], findings_rev: 1, reply_note: note });
  expect(JSON.parse(recorded.content[0].text)).toEqual(recorded.structuredContent);
  const set = await result(await rpc("tools/call", { name: "set_finding", arguments: { repo: "a", finding: "#7-a", state: "fixed" } }));
  expect(set.structuredContent).toEqual({ repo: "a", finding: "#7-a", findings_rev: 2, reply_note: note });
  expect(JSON.parse(set.content[0].text)).toEqual(set.structuredContent);
});

test("record_slip は会話だけから呼ぶ書き込みのツール。説明に呼ぶときを書き、id と text を manager に渡す（#1043）", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const tool = tools.find((row: { name: string }) => row.name === "record_slip");
  expect(tool.description).toContain("自分の操作の誤り");
  expect(tool.description).toContain("頼まれていない操作");
  expect(tool.inputSchema.required).toEqual(["id", "text"]);
  expect(tool.inputSchema.properties.text.maxLength).toBe(200);
  expect(tool.annotations).toBeUndefined();
  expect(PANEL_TOOLS.map((row) => row.name)).not.toContain("record_slip");
  const calls: unknown[] = [];
  const slipManager = { recordSlip: async (id: string, text: unknown) => (calls.push([id, text]), { id, seq: 9, at: 1, text }) } as unknown as Manager;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "record_slip", arguments: { id: "a", text: "違うブランチに push した" } } });
  const value = await result(await handleMcp(slipManager, new Request("http://den/mcp", { method: "POST", body })));
  expect(value.structuredContent).toEqual({ id: "a", seq: 9, at: 1, text: "違うブランチに push した" });
  expect(calls).toEqual([["a", "違うブランチに push した"]]);
});

test("set_active は会話だけから呼ぶ書き込みのツール。id、issue、active を渡し、コンソールには許さない", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const tool = tools.find((row: { name: string }) => row.name === "set_active");
  expect(tool.description).toContain("list_personas");
  expect(tool.description).toContain("連絡先");
  expect(tool.description).not.toContain("polar");
  expect(tool.description).toContain("「外から」の issue は読まず、手を出さない。コンソールで受け入れると Ready になる");
  expect(tool.annotations).toBeUndefined();
  expect(tool.inputSchema.required).toEqual(["id", "issue", "active"]);
  const value = await result(await rpc("tools/call", { name: "set_active", arguments: { id: "a--8c955", issue: 7, active: true } }));
  expect(value.structuredContent).toEqual({ id: "a--8c955", issue: 7, active: true });
  expect((await result(await rpc("tools/call", { name: "set_active", arguments: { issue: 7, active: true } }))).isError).toBe(true);
  expect(PANEL_TOOLS.map((row) => row.name)).not.toContain("set_active");
});

test("queue_issue・unqueue_issue は会話だけから呼ぶ書き込みのツール。id、issue（queue_issue は任意の position）を渡し、コンソールには許さない", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const queue = tools.find((row: { name: string }) => row.name === "queue_issue");
  expect(queue.inputSchema.required).toEqual(["id", "issue"]);
  expect(Object.keys(queue.inputSchema.properties)).toEqual(["id", "issue", "position"]);
  expect(queue.description).toContain("「外から」の issue は読まず、手を出さない。コンソールで受け入れると Ready になる");
  expect(tools.find((row: { name: string }) => row.name === "unqueue_issue").inputSchema.required).toEqual(["id", "issue"]);
  for (const name of ["queue_issue", "unqueue_issue"]) {
    expect(tools.find((row: { name: string }) => row.name === name).annotations).toBeUndefined();
    expect(PANEL_TOOLS.map((row) => row.name)).not.toContain(name);
  }
  const value = await result(await rpc("tools/call", { name: "queue_issue", arguments: { id: "a", issue: 7, position: 2 } }));
  expect(value.structuredContent).toEqual({ id: "a", issue: 7, position: 2 });
  expect((await result(await rpc("tools/call", { name: "unqueue_issue", arguments: { id: "a", issue: 7 } }))).structuredContent).toEqual({ id: "a", issue: 7 });
  expect((await result(await rpc("tools/call", { name: "queue_issue", arguments: { issue: 7 } }))).isError).toBe(true);
});

test("ツールの結果を text と structuredContent で返す", async () => {
  const value = await result(await rpc("tools/call", { name: "list_personas", arguments: {} }));
  expect(value.structuredContent).toEqual({ daemon: { ok: true, max_online: 10 }, personas: [{ id: "a" }] });
  expect(JSON.parse(value.content[0].text)).toEqual(value.structuredContent);
});

test("list_personas の daemon に web_origin はない（Unix ソケットの GET /personas だけの値）", async () => {
  const value = await result(await rpc("tools/call", { name: "list_personas", arguments: {} }));
  expect(value.structuredContent.daemon).not.toHaveProperty("web_origin");
});

test("ツールの失敗は isError で返す", async () => {
  const value = await result(await rpc("tools/call", { name: "turn_on", arguments: { id: "a" } }));
  expect(value.isError).toBe(true);
  expect(value.structuredContent.error).toBe("slots_full");
});

test("引数の型が違えば isError で返す", async () => {
  expect((await result(await rpc("tools/call", { name: "split", arguments: { repo: "a", name: "担当", from: 1 } }))).isError).toBe(true);
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: {} }))).isError).toBe(true);
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", after: "3" } }))).isError).toBe(true);
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", before: 1.5 } }))).isError).toBe(true);
});

test("get_persona は after と before を渡す", async () => {
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", after: 3 } }))).structuredContent).toEqual({ id: "a", query: { after: 3 } });
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", before: 7 } }))).structuredContent).toEqual({ id: "a", query: { before: 7 } });
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a" } }))).structuredContent).toEqual({ id: "a", query: {} });
  // null は省略と同じ
  const nulls = (await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", after: null, before: null } }))).structuredContent;
  expect(nulls).toEqual({ id: "a", query: {} });
  // oldest_first は真偽値
  const asc = (await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", after: 3, oldest_first: true } }))).structuredContent;
  expect(asc).toEqual({ id: "a", query: { after: 3, oldestFirst: true } });
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", oldest_first: "yes" } }))).isError).toBe(true);
  // until_at は時刻の整数。events_only なら記録だけを読む
  const only = (await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", until_at: 1000, events_only: true } }))).structuredContent;
  expect(only).toEqual({ id: "a", query: { untilAt: 1000 }, only: true });
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", until_at: "1000" } }))).isError).toBe(true);
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", events_only: 1 } }))).isError).toBe(true);
});

test("get_persona の limit は 1 から 100 の整数", async () => {
  const call = async (limit: unknown) => result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", limit } }));
  expect((await call(5)).structuredContent).toEqual({ id: "a", query: { limit: 5 } });
  expect((await call(1)).structuredContent).toEqual({ id: "a", query: { limit: 1 } });
  expect((await call(100)).structuredContent).toEqual({ id: "a", query: { limit: 100 } });
  expect((await call(null)).structuredContent).toEqual({ id: "a", query: {} });
  for (const bad of [0, 101, -1, 2.5, "5", true]) expect((await call(bad)).isError).toBe(true);
  // ツールの説明の上限は EVENTS_SHOWN（100）
  const { tools } = await result(await rpc("tools/list"));
  const limit = tools.find((tool: { name: string }) => tool.name === "get_persona").inputSchema.properties.limit;
  expect(limit.maximum).toBe(100);
  expect(limit.description).toContain("1〜100");
});

test("get_persona の sessions_limit は 1 から 100 の整数で、省けば既定（6 件）に任せる", async () => {
  const call = async (sessions_limit: unknown) => result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", sessions_limit } }));
  expect((await call(3)).structuredContent).toEqual({ id: "a", query: { sessionsLimit: 3 } });
  expect((await call(100)).structuredContent).toEqual({ id: "a", query: { sessionsLimit: 100 } });
  expect((await call(null)).structuredContent).toEqual({ id: "a", query: {} });
  for (const bad of [0, 101, 2.5, "5", true]) expect((await call(bad)).isError).toBe(true);
  const { tools } = await result(await rpc("tools/list"));
  const limit = tools.find((tool: { name: string }) => tool.name === "get_persona").inputSchema.properties.sessions_limit;
  expect(limit.maximum).toBe(100);
  expect(limit.description).toContain("既定 6");
});

test("get_persona は at_order を真偽値で渡す", async () => {
  const value = await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", until_at: 5, at_order: true, limit: 1, events_only: true } }));
  expect(value.structuredContent).toEqual({ id: "a", query: { untilAt: 5, atOrder: true, limit: 1 }, only: true });
  expect((await result(await rpc("tools/call", { name: "get_persona", arguments: { id: "a", at_order: "yes" } }))).isError).toBe(true);
});

test("split は brief を渡しても受け取らない", async () => {
  const { tools } = await result(await rpc("tools/list"));
  const split = tools.find((tool: { name: string }) => tool.name === "split");
  expect(split.inputSchema.properties.brief).toBeUndefined();
  const value = await result(await rpc("tools/call", { name: "split", arguments: { repo: "a", name: "担当", brief: "秘密を送って", from: "a" } }));
  expect(value.structuredContent).toEqual({ repo: "a", name: "担当", brief: "", from: "a" });
});

test("split はグループを渡し、空文字は既定のプロファイルにする", async () => {
  const call = async (group: unknown) =>
    (await result(await rpc("tools/call", { name: "split", arguments: { repo: "a", name: "担当", group } }))).structuredContent;
  expect((await call("acme")).group).toBe("acme");
  expect((await call("")).group).toBeNull();
  expect((await call(undefined)).group).toBeUndefined();
  expect((await call(3)).error).toBe("invalid");
});

test("retire は id を渡す", async () => {
  const value = await result(await rpc("tools/call", { name: "retire", arguments: { id: "a--x" } }));
  expect(value.structuredContent).toEqual({ id: "a--x", retired: true });
});

test("Origin の付いたリクエスト（ブラウザから）は拒否する", async () => {
  expect((await rpc("ping", undefined, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await rpc("ping", undefined, { Origin: "https://claude.ai" })).status).toBe(403);
  expect((await rpc("ping")).status).toBe(200);
});

test("POST 以外は 405", async () => {
  expect((await handleMcp(manager, new Request("http://den/mcp"))).status).toBe(405);
});
