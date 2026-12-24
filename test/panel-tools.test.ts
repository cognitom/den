import { expect, test } from "bun:test";
import { handleApi } from "../src/api/api.ts";
import { DenError } from "../src/state/errors.ts";
import type { Manager } from "../src/manager.ts";
import { handleMcp } from "../src/mcp/mcp.ts";
import { callTool, MCP_TOOLS, PANEL_TOOLS } from "../src/mcp/tools.ts";

// コンソールだけが使うツール。HTTP サーバーの /api/ で呼ぶ

const mergeCalls: unknown[][] = [];
const manager = {
  daemon: () => ({ ok: true, max_online: 10 }),
  personaDesk: { list: async () => [{ id: "a" }] },
  mergeDesk: {
    setMerge: async (id: string, mode: unknown, issues: unknown) => {
      mergeCalls.push([id, mode, issues]);
      return { mode, issues };
    },
  },
  queueDesk: {
    advanceIssue: async (repo: string, issue: unknown, persona: string) => ({ repo, issue, persona: { id: persona, name: "表示A/担当" }, position: 2 }),
    stopIssue: async (repo: string, issue: unknown) => ({ repo, issue, persona: { id: "a", name: "表示A" }, work_rev: 3 }),
  },
  issueDesk: {
    acceptIssue: async (repo: string, issue: unknown) => ({ repo, issue, accepted: true }),
    requestReview: async (repo: string, issue: unknown) => ({ repo, issue, persona: { id: "a", name: "表示A" } }),
    getIssue: async (repo: string, issue: unknown) => {
      if (issue === 9) throw new DenError("invalid", "#9 は issue ではありません（PR の番号か、ない番号です）");
      return { number: issue, title: "題", body: "## 本文\n\n- 項目", state: "open", labels: ["bug"], author: "someone", created_at: 1000, updated_at: 2000, url: `https://github.com/o/${repo}/issues/${issue}` };
    },
    closedIssues: async (repo: string, query: unknown) => ({ repo, query, issues: [], more: false }),
    workingIssues: async () => ({ issues: [] }),
    issueLog: async (repo: string, issue: unknown, before: unknown, limit: unknown) => ({ repo, issue, before: before ?? null, limit: limit ?? null, events: [] }),
    work: async (repo: string) => {
      if (repo === "nope") throw new DenError("not_found", "リポジトリが見つかりません");
      return { repo, issues: [], pulls: [] };
    },
    refreshWork: async (repo: string) => ({ repo, issues: [], pulls: [], refreshed: true }),
  },
  emergencyDesk: {
    emergencyStop: async (repo: string) => ({ repo, stopped: true, personas: [], failed: [] }),
    emergencyResume: async (repo: string) => ({ repo, stopped: false }),
  },
  napDesk: {
    askNap: async (id: string) => ({ id, name: "表示A" }),
    askNapAll: async () => ({ now: 2, later: 3 }),
  },
  powerDesk: { setModel: async (id: string, model: string | null) => ({ id, model }) },
  eventDesk: {
    flagDigest: (message: unknown, flagged: unknown) => ({ message, flagged, flagged_at: flagged ? 1000 : null, rev: 3 }),
    flaggedDigests: async () => ({ digests: [] }),
    timeline: async (before: unknown, limit: unknown) => ({ before: before ?? null, limit: limit ?? null, events: [], more: false, latest: 0 }),
    repoTimeline: async (repo: string, before: unknown, limit: unknown) => ({ repo, before: before ?? null, limit: limit ?? null, events: [], more: false }),
    activity: async () => ({ personas: [] }),
  },
  questionDesk: {
    changeDeclined: async (repo: string, finding: unknown, to: "accepted" | "split") => ({ repo, finding, ...(to === "split" ? { split: true } : {}), persona: { id: "a", name: "💻 表示A" } }),
    listQuestions: async (repo: unknown, waiting?: unknown) => ({ repo, ...(waiting === undefined ? {} : { waiting }), personas: [], questions_rev: {} }),
    answerQuestion: async (id: unknown, choice: unknown) => ({ id, choice }),
    dismissQuestion: async (id: unknown) => ({ id, dismissed: true }),
    explainCommand: async (persona: string, seq: unknown) => ({ persona: { id: persona, name: "💻 表示A" }, support: { id: "_support", name: "🛟 サポート" }, seq }),
    getPush: () => ({ public_key: "B", kinds: null }),
    setPush: (_subscription: unknown, kinds: unknown) => ({ kinds }),
    removePush: () => ({ removed: true }),
  },
  repoDesk: {
    list: async () => ({ repos: [] }),
    add: async (repo: string, dir: string) => ({ name: "den", repo, path: dir, cloned: true }),
    previewScan: async (dir: string) => ({ dir, candidates: [], conflicts: [], skipped: [] }),
    edit: async (name: string, changes: object) => ({ name, changes }),
    clone: async (name: string) => ({ name, present: true }),
  },
  canonDesk: {
    canonRemote: async () => ({ remote: null, account: "me" }),
    connectCanon: async (repo: string, visibility: unknown) => ({ remote: { name: "origin", url: `https://github.com/${repo}.git`, repo }, created: true, visibility, pushed: false, push_error: null }),
    disconnectCanon: async () => ({ removed: null }),
    setCanonSync: async (sync: unknown) => ({ sync, pushed: false, push_error: null }),
  },
  filterDesk: {
    list: async () => ({ entries: [], off: [], off_error: null }),
    setOff: async (id: unknown, off: unknown) => ({ id, off, off_ids: off ? [id] : [] }),
    custom: async () => ({ text: null, toml: false, build: { state: "idle" } }),
    save: async (text: unknown) => ({ text, toml: false, build: { state: "building" } }),
  },
  logFilterDesk: {
    list: () => ({ tools: [], learned_at: null, learning: true }),
    set: async (name: unknown, choice: unknown) => ({ name, choice: choice === "default" ? null : choice }),
  },
  meetingDesk: {
    requireMeeting: () => ({
      get: async () => ({ frequency: "manual", last_at: null, next_at: null, running: null, last_result: null }),
      setFrequency: async (frequency: unknown) => ({ frequency, last_at: null, next_at: null, running: null, last_result: null }),
      stepCapacity: async (delta: number) => ({ frequency: "manual", last_at: null, next_at: null, running: null, last_result: null, memory_capacity: 80 + delta }),
    }),
    openMeeting: async () => ({ frequency: "manual", last_at: 1, next_at: null, running: { started_at: 1 }, last_result: null }),
    requireShared: () => ({
      list: async () => ({ items: [] }),
      get: async (name: unknown) => ({ name, title: "題", description: "要点", type: "feedback", text: "本文" }),
    }),
    deleteSharedMemory: async (name: unknown) => ({ name, lines_removed: 2 }),
    setSharedMemoryCore: async (name: unknown, core: unknown) => ({ name, core }),
    listReports: async (input: object) => ({ input, today: "2026-12-04", months: [], days: [], more: false }),
    requireReports: () => ({ get: async (name: unknown) => ({ name, kind: "flash", day: "2026-12-04", text: "# 速報" }) }),
  },
  signinDesk: {
    listSignins: async () => ({ profiles: [] }),
    getSignin: (profile: string) => ({ profile, state: "idle" }),
    startSignin: (profile: string) => ({ profile, state: "starting" }),
    sendSigninCode: (profile: string) => ({ profile, state: "checking" }),
  },
} as unknown as Manager;

/** `/api/<name>` を呼び、ステータスコードとボディの JSON を返す。 */
const api = async (name: string, args: object) => {
  const response = await handleApi(manager, new Request(`http://den/api/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) }));
  return { status: response.status, body: (await response.json()) as any };
};
const call = async (name: string, args: object) => (await api(name, args)).body;

const rpc = async (method: string, params?: unknown) => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return (await (await handleMcp(manager, new Request("http://den/mcp", { method: "POST", body }))).json()) as any;
};

const tool = (name: string) => PANEL_TOOLS.find((row) => row.name === name) as any;
const names = (tools: readonly { name: string }[]) => tools.map((row) => row.name);

const PANEL_ONLY_NAMES = [
  "set_merge",
  "accept_issue",
  "request_review",
  "advance_issue",
  "stop_issue",
  "emergency_stop",
  "emergency_resume",
  "ask_nap",
  "ask_nap_all",
  "set_model",
  "get_issue",
  "list_work",
  "refresh_work",
  "list_closed_issues",
  "list_timeline",
  "list_repo_timeline",
  "list_working_issues",
  "list_activity",
  "get_issue_log",
  "flag_digest",
  "accept_finding",
  "split_finding",
  "list_questions",
  "answer_question",
  "dismiss_question",
  "get_push",
  "set_push",
  "remove_push",
  "list_signins",
  "get_signin",
  "start_signin",
  "send_signin_code",
  "explain_command",
  "get_backup",
  "connect_backup",
  "disconnect_backup",
  "set_backup_sync",
  "list_filters",
  "set_filter_off",
  "list_log_filter",
  "set_log_filter",
  "get_custom_filter",
  "save_custom_filter",
  "get_meeting",
  "set_meeting_frequency",
  "step_memory_capacity",
  "open_meeting",
  "list_shared_memory",
  "get_shared_memory",
  "delete_shared_memory",
  "set_shared_memory_core",
  "list_reports",
  "get_report",
];

const REPO_TOOL_NAMES = ["list_repos", "add_repo", "preview_scan", "edit_repo", "clone_repo"];

test("リポジトリのツールは MCP のエンドポイントと /api/ の両方に出し、説明は「コンソールとサポートが使う。ほかの人格は会話では呼ばない。」で始まる（サポートが取り込みに使う）", async () => {
  const listed = (await rpc("tools/list")).result.tools.map((row: { name: string }) => row.name);
  const calls: [string, object][] = [
    ["list_repos", {}],
    ["add_repo", { repo: "o/den", dir: "~/p/den" }],
    ["preview_scan", {}],
    ["edit_repo", { name: "den", emoji: "🦊" }],
    ["clone_repo", { name: "den" }],
  ];
  expect(calls.map(([name]) => name)).toEqual(REPO_TOOL_NAMES);
  for (const [name, args] of calls) {
    expect(names(PANEL_TOOLS)).toContain(name);
    expect(listed).toContain(name);
    expect(tool(name).description.startsWith("コンソールとサポートが使う。ほかの人格は会話では呼ばない。")).toBe(true);
    const result = (await rpc("tools/call", { name, arguments: args })).result;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual((await api(name, args)).body);
  }
});

test("コンソールのツールの前の名前（get_canon_remote など）は、コンソールのエンドポイントでも MCP のエンドポイントでも知らないツール", async () => {
  const pairs: [string, string, Record<string, unknown>][] = [
    ["get_canon_remote", "get_backup", {}],
    ["connect_canon", "connect_backup", { repo: "me/den-config", visibility: "private" }],
    ["disconnect_canon", "disconnect_backup", {}],
    ["set_canon_sync", "set_backup_sync", { sync: true }],
  ];
  for (const [old, now, args] of pairs) {
    expect(names(PANEL_TOOLS)).not.toContain(old);
    expect((await api(now, args)).status).toBe(200);
    expect((await api(old, args)).status).toBe(404);
    expect((await rpc("tools/call", { name: old, arguments: args })).error.code).toBe(-32602);
    for (const door of ["mcp", "panel"] as const) await expect(callTool(manager, door, old, args)).rejects.toMatchObject({ code: "unknown_tool" });
  }
});

test("コンソールだけのツールは MCP の tools/list に出さず、tools/call では知らないツール（-32602）。/api/ では呼べる", async () => {
  expect(names(PANEL_TOOLS).filter((name) => !names(MCP_TOOLS).includes(name))).toEqual(PANEL_ONLY_NAMES);
  const listed = (await rpc("tools/list")).result.tools.map((row: { name: string }) => row.name);
  const calls: [string, object][] = [
    ["set_merge", { id: "a", mode: "all" }],
    ["accept_issue", { repo: "a", issue: 7 }],
    ["request_review", { repo: "a", issue: 7 }],
    ["advance_issue", { repo: "a", issue: 7, persona: "a" }],
    ["stop_issue", { repo: "a", issue: 7 }],
    ["emergency_stop", { repo: "a" }],
    ["emergency_resume", { repo: "a" }],
    ["ask_nap", { id: "a" }],
    ["ask_nap_all", {}],
    ["set_model", { id: "a", model: "opus" }],
    ["get_issue", { repo: "a", issue: 7 }],
    ["list_work", { repo: "a" }],
    ["refresh_work", { repo: "a" }],
    ["list_closed_issues", { repo: "a" }],
    ["list_timeline", {}],
    ["list_repo_timeline", { repo: "a" }],
    ["list_working_issues", {}],
    ["list_activity", {}],
    ["get_issue_log", { repo: "a", issue: 7 }],
    ["flag_digest", { message: 1, flagged: true }],
    ["accept_finding", { repo: "a", finding: "#7-a" }],
    ["split_finding", { repo: "a", finding: "#7-a" }],
    ["list_questions", {}],
    ["answer_question", { id: "#q1", choice: 1 }],
    ["dismiss_question", { id: "#q1" }],
    ["get_push", {}],
    ["set_push", { subscription: { endpoint: "https://push.example.test/1", keys: { p256dh: "B", auth: "A" } }, kinds: ["question"] }],
    ["remove_push", { endpoint: "https://push.example.test/1" }],
    ["list_signins", {}],
    ["get_signin", { profile: "~/.claude" }],
    ["start_signin", { profile: "~/.claude" }],
    ["send_signin_code", { profile: "~/.claude", code: "a1b2C3d4e5F6g7h8#9i0J1k2L3m4" }],
    ["explain_command", { persona: "a", seq: 1 }],
    ["get_backup", {}],
    ["connect_backup", { repo: "me/den-config", visibility: "private" }],
    ["disconnect_backup", {}],
    ["set_backup_sync", { sync: false }],
    ["list_filters", {}],
    ["set_filter_off", { id: "docker", off: true }],
    ["list_log_filter", {}],
    ["set_log_filter", { name: "Read", choice: "on" }],
    ["get_custom_filter", {}],
    ["save_custom_filter", { text: "# 例" }],
    ["get_meeting", {}],
    ["set_meeting_frequency", { frequency: "weekly" }],
    ["step_memory_capacity", { delta: 1 }],
    ["open_meeting", {}],
    ["list_shared_memory", {}],
    ["get_shared_memory", { name: "x" }],
    ["delete_shared_memory", { name: "x" }],
    ["set_shared_memory_core", { name: "x", core: true }],
    ["list_reports", { month: "2026-12" }],
    ["get_report", { name: "2026-12-04-01.md" }],
  ];
  for (const [name, args] of calls) {
    expect(listed).not.toContain(name);
    expect((await rpc("tools/call", { name, arguments: args })).error.code).toBe(-32602);
    expect((await api(name, args)).status).toBe(200);
  }
});

test("callTool はエンドポイントごとに呼べるツールを絞る。MCP のエンドポイントからコンソールのツール、コンソールのエンドポイントから会話のツールは unknown_tool", async () => {
  for (const name of PANEL_ONLY_NAMES) {
    await expect(callTool(manager, "mcp", name, { id: "a", repo: "a", issue: 7 })).rejects.toMatchObject({ code: "unknown_tool" });
  }
  for (const name of ["set_active", "queue_issue", "unqueue_issue", "ask_question", "list_my_questions", "record_answer", "withdraw_question", "save_diary"]) {
    await expect(callTool(manager, "panel", name, { id: "a", issue: 7, working: true })).rejects.toMatchObject({ code: "unknown_tool" });
  }
  await expect(callTool(manager, "panel", "nope", {})).rejects.toMatchObject({ code: "unknown_tool" });
  expect(await callTool(manager, "panel", "accept_issue", { repo: "a", issue: 7 })).toEqual({ repo: "a", issue: 7, accepted: true });
});

test("コンソールだけのツールの説明は「コンソールの内部用。会話では呼ばない。」で始まる", () => {
  for (const name of PANEL_ONLY_NAMES) expect(tool(name).description.startsWith("コンソールの内部用。会話では呼ばない。")).toBe(true);
});

test("list_questions は読むだけのツールで repo は任意。answer_question は書き込みのツールで、id（#q12）と choice だけを渡し、自由な文（text）は invalid", async () => {
  expect(tool("list_questions").annotations).toEqual({ readOnlyHint: true });
  expect(tool("list_questions").inputSchema.required).toBeUndefined();
  expect(await call("list_questions", { repo: "a" })).toEqual({ repo: "a", personas: [], questions_rev: {} });
  // waiting は任意の真偽値（「通知」の画面は答えを待つものだけを読む）
  expect(Object.keys(tool("list_questions").inputSchema.properties)).toEqual(["repo", "waiting"]);
  expect(await call("list_questions", { waiting: true })).toEqual({ repo: undefined, waiting: true, personas: [], questions_rev: {} });
  expect(tool("answer_question").annotations).toBeUndefined();
  expect(tool("answer_question").inputSchema.required).toEqual(["id", "choice"]);
  expect(Object.keys(tool("answer_question").inputSchema.properties)).toEqual(["id", "choice"]);
  expect(await call("answer_question", { id: "#q12", choice: "ask" })).toEqual({ id: "#q12", choice: "ask" });
  for (const args of [{ id: "#q12", choice: "ask", text: "短く" }, { id: "#q12", text: "短く" }]) {
    expect((await call("answer_question", args)).error).toBe("invalid");
  }
  expect(tool("list_questions").description).toContain("#q<番号>（#q12）");
  expect(tool("answer_question").inputSchema.properties.id.description).toContain("#q<番号>（#q12）");
});

test("dismiss_question は書き込みのツールで、id（#q12）だけを渡す", async () => {
  expect(tool("dismiss_question").annotations).toBeUndefined();
  expect(tool("dismiss_question").inputSchema.required).toEqual(["id"]);
  expect(Object.keys(tool("dismiss_question").inputSchema.properties)).toEqual(["id"]);
  expect(await call("dismiss_question", { id: "#q12" })).toEqual({ id: "#q12", dismissed: true });
});

test("list_timeline・list_working_issues は読むだけのツール。list_timeline は任意の before と 1〜200 の limit を渡す", async () => {
  expect(tool("list_timeline").annotations).toEqual({ readOnlyHint: true });
  expect(tool("list_working_issues").annotations).toEqual({ readOnlyHint: true });
  expect(await call("list_timeline", {})).toEqual({ before: null, limit: null, events: [], more: false, latest: 0 });
  expect(await call("list_timeline", { before: 30, limit: 200 })).toEqual({ before: 30, limit: 200, events: [], more: false, latest: 0 });
  expect((await api("list_timeline", { limit: 201 })).body.error).toBe("invalid");
  expect((await api("list_timeline", { before: "x" })).body.error).toBe("invalid");
  expect(await call("list_working_issues", {})).toEqual({ issues: [] });
});

test("get_issue_log は読むだけのツールで、repo と issue に、任意の before と 1〜200 の limit を渡す（#1150）", async () => {
  expect(tool("get_issue_log").annotations).toEqual({ readOnlyHint: true });
  expect(await call("get_issue_log", { repo: "a", issue: 7 })).toEqual({ repo: "a", issue: 7, before: null, limit: null, events: [] });
  expect(await call("get_issue_log", { repo: "a", issue: 7, before: 30, limit: 200 })).toEqual({ repo: "a", issue: 7, before: 30, limit: 200, events: [] });
  expect((await api("get_issue_log", { repo: "a", issue: 7, limit: 201 })).body.error).toBe("invalid");
});

test("explain_command は書き込みのツール。persona と記録の seq を渡し（コマンドの文は受け取らない）、打った人格とサポートを返す", async () => {
  const row = tool("explain_command");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["persona", "seq"]);
  expect(Object.keys(row.inputSchema.properties)).toEqual(["persona", "seq"]);
  expect(await call("explain_command", { persona: "a", seq: 12 })).toEqual({
    persona: { id: "a", name: "💻 表示A" },
    support: { id: "_support", name: "🛟 サポート" },
    seq: 12,
  });
  expect((await call("explain_command", { seq: 12 })).error).toBe("invalid");
});

test("wait_changes はどのエンドポイントにも出さない（コンソールへの変化は /api/events の SSE で届ける）", async () => {
  expect(names(PANEL_TOOLS)).not.toContain("wait_changes");
  expect(names(MCP_TOOLS)).not.toContain("wait_changes");
  expect(await api("wait_changes", { id: "a" })).toMatchObject({ status: 404, body: { error: "unknown_tool" } });
});

test("会話の表のツール（list_messages）はない", async () => {
  expect(names(PANEL_TOOLS)).not.toContain("list_messages");
  expect((await api("list_messages", { id: "a" })).body).toMatchObject({ error: "unknown_tool" });
});

test("flag_digest は書き込みのツール。会話の行の id とフラグを渡す。list_flagged_digests は読むだけで、MCP のエンドポイントにも出す", async () => {
  const row = tool("flag_digest");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["message", "flagged"]);
  expect(await call("flag_digest", { message: 5, flagged: true })).toEqual({ message: 5, flagged: true, flagged_at: 1000, rev: 3 });
  const list = tool("list_flagged_digests");
  expect(list.annotations).toEqual({ readOnlyHint: true });
  expect(names(MCP_TOOLS)).toContain("list_flagged_digests");
  expect(await call("list_flagged_digests", {})).toEqual({ digests: [] });
  expect((await rpc("tools/call", { name: "list_flagged_digests", arguments: {} })).result.isError).toBeFalsy();
});

test("accept_finding は書き込みのツール。repo と指摘の指し方を渡し、知らせた人格を返す", async () => {
  const row = tool("accept_finding");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["repo", "finding"]);
  expect(await call("accept_finding", { repo: "den", finding: "#622-b" })).toEqual({ repo: "den", finding: "#622-b", persona: { id: "a", name: "💻 表示A" } });
  expect((await call("accept_finding", { finding: "#622-b" })).error).toBe("invalid");
});

test("split_finding は書き込みのツール。repo と指摘の指し方を渡し、知らせた人格を返す", async () => {
  const row = tool("split_finding");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["repo", "finding"]);
  expect(await call("split_finding", { repo: "den", finding: "#622-b" })).toEqual({ repo: "den", finding: "#622-b", split: true, persona: { id: "a", name: "💻 表示A" } });
  expect((await call("split_finding", { finding: "#622-b" })).error).toBe("invalid");
});

test("set_merge は id、mode、issues を渡し、変更後のマージ権を返す", async () => {
  mergeCalls.length = 0;
  expect(await call("set_merge", { id: "a", mode: "issues", issues: [90, 91] })).toEqual({ mode: "issues", issues: [90, 91] });
  expect(mergeCalls).toEqual([["a", "issues", [90, 91]]]);
  expect((await call("set_merge", { mode: "all" })).error).toBe("invalid");
});

test("accept_issue は書き込みのツール。repo、issue を渡す", async () => {
  const row = tool("accept_issue");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["repo", "issue"]);
  expect(await call("accept_issue", { repo: "a", issue: 7 })).toEqual({ repo: "a", issue: 7, accepted: true });
  expect((await call("accept_issue", { issue: 7 })).error).toBe("invalid");
});

test("request_review は書き込みのツール。repo、issue を渡し、頼んだ人格を返す", async () => {
  const row = tool("request_review");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["repo", "issue"]);
  expect(await call("request_review", { repo: "a", issue: 7 })).toEqual({ repo: "a", issue: 7, persona: { id: "a", name: "表示A" } });
  expect((await call("request_review", { issue: 7 })).error).toBe("invalid");
});

test("advance_issue は書き込みのツール。repo、issue、persona を渡し、入れた人格と位置を返す", async () => {
  const row = tool("advance_issue");
  expect(row.annotations).toBeUndefined();
  expect(row.inputSchema.required).toEqual(["repo", "issue", "persona"]);
  expect(await call("advance_issue", { repo: "a", issue: 7, persona: "a--m" })).toEqual({ repo: "a", issue: 7, persona: { id: "a--m", name: "表示A/担当" }, position: 2 });
  expect((await call("advance_issue", { repo: "a", issue: 7 })).error).toBe("invalid");
});

test("リポジトリのツール: list_repos・preview_scan は読むだけ。preview_scan の dir の既定は ~。add_repo・edit_repo は引数をそのまま渡す", async () => {
  expect(tool("list_repos").annotations).toEqual({ readOnlyHint: true });
  expect(tool("preview_scan").annotations).toEqual({ readOnlyHint: true });
  expect(tool("add_repo").annotations).toBeUndefined();
  expect(tool("edit_repo").annotations).toBeUndefined();
  expect(await call("list_repos", {})).toEqual({ repos: [] });
  expect((await call("preview_scan", {})).dir).toBe("~");
  expect((await call("preview_scan", { dir: "/srv" })).dir).toBe("/srv");
  expect((await call("preview_scan", { dir: 3 })).error).toBe("invalid");
  expect(await call("add_repo", { repo: "o/den", dir: "~/p/den" })).toEqual({ name: "den", repo: "o/den", path: "~/p/den", cloned: true });
  expect((await call("add_repo", { repo: "o/den" })).error).toBe("invalid");
  expect(await call("edit_repo", { name: "den", group: null, path: "/x" })).toEqual({ name: "den", changes: { group: null } });
  expect((await call("edit_repo", { emoji: "🦊" })).error).toBe("invalid");
  expect(tool("clone_repo").annotations).toBeUndefined();
  expect(await call("clone_repo", { name: "den" })).toEqual({ name: "den", present: true });
  expect((await call("clone_repo", {})).error).toBe("invalid");
});

test("edit_repo の merge_branches は /api/ からだけ渡し、MCP のエンドポイントからは invalid（人格が自分のマージの制限を外せない。#1089）", async () => {
  expect(await call("edit_repo", { name: "den", merge_branches: ["main"] })).toEqual({ name: "den", changes: { merge_branches: ["main"] } });
  const result = (await rpc("tools/call", { name: "edit_repo", arguments: { name: "den", merge_branches: [] } })).result;
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toBe("merge_branches はコンソールからだけ変えられます");
  expect((await rpc("tools/call", { name: "edit_repo", arguments: { name: "den", emoji: "🦊" } })).result.isError).toBeFalsy();
  // 対象外フォルダは、MCP からも変えられる（#1135）
  const dirs = (await rpc("tools/call", { name: "edit_repo", arguments: { name: "den", excluded_dirs: ["spec"] } })).result;
  expect(dirs.isError).toBeFalsy();
  expect(JSON.parse(dirs.content[0].text)).toEqual({ name: "den", changes: { excluded_dirs: ["spec"] } });
});

test("get_issue は読むだけのツール。repo、issue を渡し、/api/get_issue が本文を返す。MCP のエンドポイントの一覧には出さない", async () => {
  const row = tool("get_issue");
  expect(row.annotations).toEqual({ readOnlyHint: true });
  expect(row.inputSchema.required).toEqual(["repo", "issue"]);
  expect(await api("get_issue", { repo: "a", issue: 7 })).toEqual({
    status: 200,
    body: { number: 7, title: "題", body: "## 本文\n\n- 項目", state: "open", labels: ["bug"], author: "someone", created_at: 1000, updated_at: 2000, url: "https://github.com/o/a/issues/7" },
  });
  expect(await api("get_issue", { repo: "a", issue: 9 })).toMatchObject({ status: 400, body: { error: "invalid" } });
  expect((await call("get_issue", { issue: 7 })).error).toBe("invalid");
  expect((await rpc("tools/list")).result.tools.map((tool: { name: string }) => tool.name)).not.toContain("get_issue");
});

test("list_work は読むだけのツール。リポジトリの短縮名を渡す", async () => {
  expect(tool("list_work").annotations).toEqual({ readOnlyHint: true });
  expect(await call("list_work", { repo: "a" })).toEqual({ repo: "a", issues: [], pulls: [] });
  expect(await api("list_work", { repo: "nope" })).toMatchObject({ status: 404, body: { error: "not_found" } });
  expect((await call("list_work", {})).error).toBe("invalid");
});

test("list_closed_issues の limit・before・before_number で、クローズした issue を読む位置を渡す", async () => {
  const read = (args: object) => call("list_closed_issues", { repo: "a", ...args });
  expect((await read({ limit: null, before: null })).query).toEqual({ before: null, limit: 10 });
  expect((await read({ limit: 5 })).query).toEqual({ before: null, limit: 5 });
  expect((await read({ before: 2000, before_number: 7 })).query).toEqual({ before: { at: 2000, number: 7 }, limit: 10 });
  expect((await read({ before: 2000 })).query).toEqual({ before: { at: 2000, number: 0 }, limit: 10 });
  for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: "5" }, { before: 1.5 }, { before_number: 7 }]) {
    expect((await read(bad)).error).toBe("invalid");
  }
});
