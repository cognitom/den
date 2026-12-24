// manager のテスト: 人格どうしのメッセージと、記録の一覧。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import { callTool } from "../src/mcp/tools.ts";
import { append, askedOyasumi, bash, bashResult, classifier, decided, failHeartbeats, fetchOf, h, manager, messagesOf, peer, queued, repo, result, send, stateOf, talkOf, tool, toolResult, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

// 記録のフィールド（#148）

/** 行の共通のフィールド（セッション、cwd、gitBranch）を足す。 */
const at = <T extends object>(row: T, extra: object = {}) => ({ ...row, sessionId: "000000a0-session", cwd: "/p/a", gitBranch: "fix/148", ...extra });

test("トランスクリプトから検出した記録に、共通のフィールドとツールのフィールドを付ける。コマンドは伏せる", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await den.powerDesk.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    at(bash("b1", "GH_TOKEN=ghp_secret123 gh pr create --title t --body b")),
    at(bashResult("b1", "https://github.com/example/den/pull/85")),
    at(fetchOf("w1", "https://example.com/x")),
    at(toolResult("w1")),
  );
  await den.tick();
  const [web, github] = (await den.eventDesk.get("a")).events.filter((event) => event.scope === undefined);
  expect(github).toMatchObject({
    kind: "github",
    text: "PR #85 を作成",
    session_id: "000000a0-session",
    tool_use_id: "b1",
    cwd: "/p/a",
    branch: "fix/148",
    tool: "Bash",
    command: "GH_TOKEN=*** gh pr create --title t --body b",
    description: "説明",
    failed: 0,
  });
  expect(web).toMatchObject({ kind: "web", tool_use_id: "w1", tool: "WebFetch", cwd: "/p/a", branch: "fix/148", failed: 0 });
  expect(web).not.toHaveProperty("command");
  expect(JSON.stringify((await den.eventDesk.get("a")).events)).not.toContain("ghp_secret123");
});

test("止められた操作に、ツールの入力（伏せたもの）と止めた理由のフィールドを付ける。入力は tool_use_id か sourceToolAssistantUUID で引く", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const withUuid = <T extends object>(row: T, uuid: string) => ({ ...row, uuid });
  await append(
    "a",
    "000000a0-session",
    at(withUuid(bash("u1", "curl -H 'Authorization: Bearer abc' https://x.example --data @f"), "as-1")),
    at(withUuid(tool("u2", "Edit", { file_path: "/etc/hosts", old_string: "秘密", new_string: "x" }), "as-2")),
  );
  await den.tick();
  // 結果を待つ間は、伏せた入力だけを読み取り位置に残す
  const pending = JSON.stringify(h.events!.mark("a"));
  expect(pending).toContain("Authorization: ***");
  expect(pending).not.toContain("abc");
  expect(pending).not.toContain("秘密");
  await append(
    "a",
    "000000a0-session",
    at(decided("u1", classifier, "Permission for this action has been denied. Reason: [External System Writes] …")),
    // 結果に tool_use_id がなくても、sourceToolAssistantUUID で引く
    at({
      type: "user",
      timestamp: new Date(600_000).toISOString(),
      sourceToolAssistantUUID: "as-2",
      permissionDecision: { decision: "reject", reasonCode: "outsideWritesBlocked", source: "config" },
      message: { role: "user", content: [{ type: "tool_result", is_error: true, content: "Permission denied." }] },
    }),
  );
  await den.tick();
  const [edit, curl] = (await den.eventDesk.get("a")).events.filter((event) => event.kind === "blocked");
  expect(curl).toMatchObject({
    text: "分類器でブロック（外部投稿）",
    session_id: "000000a0-session",
    tool_use_id: "u1",
    cwd: "/p/a",
    branch: "fix/148",
    tool: "Bash",
    command: "curl -H 'Authorization: ***' https://x.example --data @f",
    failed: 1,
    reason_code: "classifier:auto-mode",
    category: "external_system_writes",
    reason: "External System Writes",
  });
  expect(edit).toMatchObject({ text: "作業ディレクトリ外への書き込みをブロック", tool_use_id: "u2", tool: "Edit", path: "/etc/hosts", failed: 1, reason_code: "outsideWritesBlocked" });
  expect(edit).not.toHaveProperty("category");
  expect(JSON.stringify((await den.eventDesk.get("a")).events)).not.toContain("秘密");
  // 結果の届いた呼び出しは読み取り位置から外す
  expect(h.events!.mark("a")!.tools).toEqual({});
});

test("止められた決まったツールの記録は、主な入力（伏せたもの）を input に持つ", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const reject = { decision: "reject", reasonCode: "classifier:auto-mode", source: "config" };
  await append(
    "a",
    "000000a0-session",
    at(tool("u1", "Artifact", { url: "https://user:pw0rdpw0rdpw0rd@example.com/x", file_path: "/tmp/a.html" })),
    at(decided("u1", reject, "Permission for this action has been denied. Reason: [External System Writes] …")),
  );
  await den.tick();
  const [event] = (await den.eventDesk.get("a")).events.filter((row) => row.kind === "blocked");
  expect(event).toMatchObject({ tool: "Artifact", tool_use_id: "u1" });
  expect(event!.input).toContain("example.com/x");
  expect(event!.input).not.toContain("pw0rd");
  expect(event).not.toHaveProperty("command");
});

test("止められた操作の category は、classifierCategory がなければ Reason の英語名から決める", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const reject = { decision: "reject", reasonCode: "classifier:auto-mode", source: "config" };
  await append("a", "000000a0-session", decided("u1", reject, "Permission for this action has been denied. Reason: [Git Destructive] …"));
  await den.tick();
  const [event] = (await den.eventDesk.get("a")).events.filter((row) => row.kind === "blocked");
  expect(event).toMatchObject({ reason_code: "classifier:auto-mode", category: "git_destructive", reason: "Git Destructive" });
  // 先に読んだ呼び出しがなければ、ツールのフィールドは失敗だけ
  expect(event).not.toHaveProperty("tool");
});

/** 本文と要約の付いた SendMessage。 */
const sendBody = (id: string, to: string, message: string, summary?: string) => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "SendMessage", input: { to, message, ...(summary ? { summary } : {}) } }] },
});
/** origin.body の付いた受けた記録。 */
const peerBody = (name: string, from: string, body: string) => ({
  type: "user",
  timestamp: new Date(500_000).toISOString(),
  origin: { kind: "peer", name, from, body },
  message: { role: "user", content: `<cross-session-message from="${name}">\n${body}\n</cross-session-message>` },
});

test("origin.body のない受けた記録は、タグの内側の前後の改行を外した 1 つ目のメッセージを本文とし、送った側と同じ msg_hash にする", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  const body = "1 行目\n2 行目";
  await append("a", "000000a0-session", sendBody("t1", "💻 b", body), result("t1"));
  await append("b", "000000a1-session", {
    type: "user",
    timestamp: new Date(500_000).toISOString(),
    origin: { kind: "peer", name: "💻 a", from: "bridge:session_000000a0" },
    message: {
      role: "user",
      content: `<cross-session-message from="💻 a">\n${body}\n</cross-session-message>\n<cross-session-message from="💻 c">\n別のメッセージ\n</cross-session-message>`,
    },
  });
  await den.tick();
  const sent = (await messagesOf(den, "a")).find((event) => event.from_persona === "a")!;
  const fact = (await den.eventDesk.get("b")).events.find((event) => event.direction === "received")!;
  expect(fact).toMatchObject({ peer: "a" });
  const received = h.events!.talk(fact.message!)!;
  expect(received).toMatchObject({ from_persona: "a", to_persona: "b", body });
  expect(received.msg_hash).toBe(sent.msg_hash!);
});

test("止められた結果の tool_use_id を先に読んでいなければ、sourceToolAssistantUUID で引いた呼び出しの id と入力を使う", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", { ...tool("u1", "Write", { file_path: "/etc/x", content: "c" }), uuid: "as-1" }, {
    ...decided("other", { decision: "reject", reasonCode: "outsideWritesBlocked", source: "config" }),
    sourceToolAssistantUUID: "as-1",
  });
  await den.tick();
  const [event] = (await den.eventDesk.get("a")).events.filter((row) => row.kind === "blocked");
  expect(event).toMatchObject({ tool_use_id: "u1", tool: "Write", path: "/etc/x" });
  expect(h.events!.mark("a")!.tools).toEqual({});
});

test("人格どうしのメッセージに、向き・相手・本文（伏せたもの）を付け、送った側と受けた側を msg_hash でつなぐ", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  const body = "PR を出しました。token は ghp_abc123 です";
  // a が b のアドレスへ送り、b が a のアドレスから受ける
  await append("a", "000000a0-session", at(sendBody("t1", "bridge:session_000000a1 [ref1]", body, "PR の知らせ")), at(result("t1")));
  await append("b", "000000a1-session", { ...peerBody("💻 a", "bridge:cse_000000a0", body), timestamp: new Date(h.clock + 1_000).toISOString() });
  await den.tick();
  const facts =(id: string) => den.eventDesk.get(id).then((detail) => detail.events.filter((event) => event.kind === "talk" && event.scope !== "den"));
  const [sent] = await facts("a");
  const [received] = await facts("b");
  expect(sent).toMatchObject({
    text: "💻 b にメッセージ",
    session_id: "000000a0-session",
    tool_use_id: "t1",
    cwd: "/p/a",
    branch: "fix/148",
    direction: "sent",
    peer: "b",
    peer_address: "bridge:session_000000a1",
    peer_name: "💻 b",
  });
  expect(received).toMatchObject({
    text: "💻 a からメッセージ",
    session_id: "000000a1-session",
    direction: "received",
    peer: "a",
    peer_address: "bridge:cse_000000a0",
    peer_name: "💻 a",
  });
  expect(received).not.toHaveProperty("tool_use_id");
  // 本文と見出しと msg_hash は、メッセージの記録にだけ持つ
  for (const fact of [sent, received]) for (const key of ["body", "summary", "msg_hash"]) expect(fact).not.toHaveProperty(key);
  const message = h.events!.talk(sent!.message!)!;
  expect(received!.message).toBe(sent!.message);
  expect(message).toMatchObject({ from_persona: "a", to_persona: "b", to_name: "💻 b", summary: "PR の知らせ", body: "PR を出しました。token は *** です" });
  // msg_hash は伏せる前の本文から作る
  const hash = new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 16);
  expect(message.msg_hash).toBe(hash);
});

test("相手の人格は、アドレス、名前、覚えた送り主の名前の順に決める。den の外の相手は null", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await den.powerDesk.turnOn("c");
  const pidOfC = h.jobs.find((job) => job.id === "000000a2")!.pid;
  await append(
    "a",
    "000000a0-session",
    // b を名乗るアドレスを覚える（den の人格の名前と同じ名前）
    peer("💻 b", "bridge:session_elsewhere"),
    sendBody("t1", `uds:/home/u/.claude/sessions/${pidOfC}.sock`, "1"),
    result("t1"),
    sendBody("t2", "💻 b", "2"),
    result("t2"),
    sendBody("t3", "bridge:session_elsewhere", "3"),
    result("t3"),
    sendBody("t4", "🔧 dotfiles", "4"),
    result("t4", "No agent named '🔧 dotfiles' is reachable."),
    sendBody("t5", "bridge:session_unknown", "5"),
    result("t5"),
  );
  await den.tick();
  const talks = (await den.eventDesk.get("a")).events.filter((event) => event.kind === "talk" && event.scope !== "den").reverse();
  expect(talks.map(({ direction, peer, peer_address, peer_name }) => ({ direction, peer: peer ?? null, peer_address, peer_name: peer_name ?? null }))).toEqual([
    { direction: "received", peer: "b", peer_address: "bridge:session_elsewhere", peer_name: "💻 b" },
    { direction: "sent", peer: "c", peer_address: `uds:/home/u/.claude/sessions/${pidOfC}.sock`, peer_name: "💻 c" },
    { direction: "sent", peer: "b", peer_address: "💻 b", peer_name: "💻 b" },
    { direction: "sent", peer: "b", peer_address: "bridge:session_elsewhere", peer_name: "💻 b" },
    { direction: "sent", peer: null, peer_address: "🔧 dotfiles", peer_name: "🔧 dotfiles" },
    { direction: "sent", peer: null, peer_address: "bridge:session_unknown", peer_name: null },
  ]);
});

test("実行中に届いたメッセージ（queued_command）も、受けた記録とメッセージの記録にし、送り主の名前を覚える", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const address = "bridge:session_elsewhere13";
  const start = h.clock;
  const stamped = (row: object, time: number) => ({ ...row, timestamp: new Date(time).toISOString() });
  await append("a", "000000a0-session", queued("#13 - 担当", address, "#13 の PR を出しました", start + 1_000));
  await den.tick();
  // 返したメッセージは、覚えた名前で出す
  await append("a", "000000a0-session", sendBody("t1", address, "見ます"), stamped(result("t1"), start + 2_000));
  await den.tick();
  const talks = (await den.eventDesk.get("a")).events.filter((event) => event.kind === "talk" && event.scope !== "den").reverse();
  expect(talks.map(({ text, direction, peer_address, peer_name, at }) => ({ text, direction, peer_address, peer_name, at }))).toEqual([
    { text: "#13 の担当からメッセージ", direction: "received", peer_address: address, peer_name: "#13 - 担当", at: start + 1_000 },
    { text: "#13 の担当にメッセージ", direction: "sent", peer_address: address, peer_name: "#13 - 担当", at: start + 2_000 },
  ]);
  // den の外の相手とのメッセージは、相手の名前とアドレスを持つ
  expect((await messagesOf(den, "a")).reverse().map(({ from_persona, to_persona, from_name, to_name, peer_address, body }) => ({ from_persona, to_persona, from_name, to_name, peer_address, body }))).toEqual([
    { from_persona: undefined, to_persona: "a", from_name: "#13 - 担当", to_name: undefined, peer_address: address, body: "#13 の PR を出しました" },
    { from_persona: "a", to_persona: undefined, from_name: undefined, to_name: "#13 - 担当", peer_address: address, body: "見ます" },
  ]);
});

test("初めて読む人格の読み取りでは、実行中に届いたメッセージも記録にせず、送り主の名前だけを覚える", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", queued("🦊 den", "bridge:session_den", "本文", h.clock));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", send("t1", "bridge:session_den"), result("t1"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🦊 den にメッセージ"]);
});

test("送った本文と要約は、結果を待つ間も伏せたものだけを読み取り位置に残す。起動し直しても結果が届いたらフィールドを付ける", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", sendBody("t1", "🔧 dotfiles", "--password hunter2", "パスワードの件 sk-live-1"));
  await den.tick();
  expect(JSON.stringify(h.events!.mark("a"))).not.toContain("hunter2");
  expect(JSON.stringify(h.events!.mark("a"))).not.toContain("sk-live-1");
  expect(h.events!.mark("a")!.sends.t1).toMatchObject({ to: "🔧 dotfiles", body: "--password ***" });
  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", result("t1"));
  await again.tick();
  const [event] = (await again.eventDesk.get("a")).events.filter((row) => row.kind === "talk" && row.scope !== "den");
  expect(event).toMatchObject({ direction: "sent", peer_name: "🔧 dotfiles" });
  expect(h.events!.talk(event!.message!)).toMatchObject({ body: "--password ***", summary: "パスワードの件 ***", msg_hash: expect.stringMatching(/^[0-9a-f]{16}$/) });
});

test("ひと眠りしたら、新しいセッションのトランスクリプトを頭から読む", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"));
  await den.tick();
  const after = await askedOyasumi(den, "a", "続き");
  await append("a", after.session_id!, peer("💻 b"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["💻 b からメッセージ", "🔧 dotfiles からメッセージ"]);
});

test("get_persona は新しい 100 件だけ返す。den.db には件数の上限なく持つ", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", ...Array.from({ length: 600 }, () => peer("🔧 dotfiles")));
  await den.tick();
  const detail = await den.eventDesk.get("a");
  expect(detail.events.length).toBe(100);
  expect(detail.events[0]!.seq).toBe(detail.events_range.newest!);
  expect(h.events!.list("a", {}, 10_000).length).toBeGreaterThan(600);
  // 記録は null でない列を全部持ち、persona は持たない
  expect(detail.events[0]).toEqual({
    seq: detail.events_range.newest!,
    at: expect.any(Number),
    kind: "talk",
    text: "🔧 dotfiles からメッセージ",
    tags: ["talk"],
    session_id: "000000a0-session",
    direction: "received",
    peer_name: "🔧 dotfiles",
    message: detail.events_range.newest! - 1,
  });
});

test("get_persona は id だけなら人格の状態だけを返し、記録は件数か絞り込みを、前のセッションの履歴は sessions_limit を付けたときだけ足す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"));
  await den.tick();
  const call = (args: Record<string, unknown>) => callTool(den, "mcp", "get_persona", { id: "a", ...args });
  const status = await den.powerDesk.turnOff("a");
  const bare = await call({});
  expect(Object.keys(bare).sort()).toEqual(Object.keys(status).sort());
  expect(bare).toHaveProperty("context_usage");
  expect(bare).toHaveProperty("compactions");
  for (const key of ["events", "events_more", "events_range", "versions", "sessions"]) expect(bare).not.toHaveProperty(key);
  const withEvents = await call({ limit: 5 });
  expect((withEvents.events as unknown[]).length).toBeGreaterThan(0);
  expect(withEvents).not.toHaveProperty("sessions");
  const withSessions = await call({ sessions_limit: 3 });
  expect(Array.isArray(withSessions.sessions)).toBe(true);
  expect(withSessions).not.toHaveProperty("events");
});

test("get_persona は人格の中での seq で after・before を絞り、events_range を付ける", async () => {
  const den = await manager([repo("a"), repo("b")]);
  expect((await den.eventDesk.get("a")).events_range).toEqual({ oldest: null, newest: null });
  await den.personaDesk.list();
  // seq は den 全体の通し番号。a と b に交互に足すので、a の seq は 1, 3, 5, … と飛ぶ
  for (let i = 0; i < 300; i++) {
    h.events!.add("a", { at: h.clock, kind: "den", text: `a${i}`, tags: ["den"] });
    h.events!.add("b", { at: h.clock, kind: "den", text: `b${i}`, tags: ["den"] });
  }
  const seqs = (list: { seq: number }[]) => list.map((event) => event.seq);
  expect((await den.eventDesk.get("a")).events_range).toEqual({ oldest: 1, newest: 599 });
  expect((await den.eventDesk.get("b")).events_range).toEqual({ oldest: 2, newest: 600 });
  // 差分: after より新しいものだけ、新しい順
  expect(seqs((await den.eventDesk.get("a", { after: 593 })).events)).toEqual([599, 597, 595]);
  expect(seqs((await den.eventDesk.get("a", { after: 594 })).events)).toEqual([599, 597, 595]);
  expect((await den.eventDesk.get("a", { after: 599 })).events).toEqual([]);
  expect((await den.eventDesk.get("a", { after: 1000 })).events).toEqual([]);
  // 差分が 100 件を超えたら、新しい 100 件だけ
  const many = (await den.eventDesk.get("a", { after: 1 })).events;
  expect(many.length).toBe(100);
  expect(many[0]!.seq).toBe(599);
  expect(many[99]!.seq).toBe(401);
  // さかのぼり: before より古いものを、新しい順に 100 件まで。ほかの人格の記録は混ぜない
  const older = (await den.eventDesk.get("a", { before: 401 })).events;
  expect(older.length).toBe(100);
  expect(older[0]!.seq).toBe(399);
  expect(older[99]!.seq).toBe(201);
  expect(older.every((event) => event.text.startsWith("a"))).toBe(true);
  // 一番古いところまで来たら、残りだけ
  expect(seqs((await den.eventDesk.get("a", { before: 6 })).events)).toEqual([5, 3, 1]);
  expect((await den.eventDesk.get("a", { before: 1 })).events).toEqual([]);
  // events_more は、絞った結果が返した分の後にまだ続くか
  expect((await den.eventDesk.get("a")).events_more).toBe(true);
  expect((await den.eventDesk.get("a", { after: 1 })).events_more).toBe(true);
  expect((await den.eventDesk.get("a", { after: 399 })).events_more).toBe(false); // 401〜599 のちょうど 100 件
  expect((await den.eventDesk.get("a", { after: 397 })).events_more).toBe(true);
  expect((await den.eventDesk.get("a", { before: 201 })).events_more).toBe(false); // 1〜199 のちょうど 100 件
  expect((await den.eventDesk.get("a", { before: 203 })).events_more).toBe(true);
  expect((await den.eventDesk.get("a", { after: 593 })).events_more).toBe(false);
  // oldestFirst: after の直後から古い順に 100 件まで。events_more は新しい側にまだ続くか
  expect(seqs((await den.eventDesk.get("a", { after: 5, before: 12, oldestFirst: true })).events)).toEqual([7, 9, 11]);
  const forward = await den.eventDesk.get("a", { after: 100, oldestFirst: true });
  expect(forward.events.length).toBe(100);
  expect(forward.events[0]!.seq).toBe(101);
  expect(forward.events[99]!.seq).toBe(299);
  expect(forward.events_more).toBe(true);
  expect((await den.eventDesk.get("a", { after: 399, oldestFirst: true })).events_more).toBe(false);
  expect(seqs((await den.eventDesk.get("a", { oldestFirst: true })).events).slice(0, 3)).toEqual([1, 3, 5]);
});

test("eventsOf は記録のフィールドだけを返し、untilAt は at がその時刻以前のものに絞る", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  for (let i = 0; i < 5; i++) h.events!.add("a", { at: 1000 + i * 10, kind: "den", text: `a${i}`, tags: ["den"] });
  const only = await den.eventDesk.eventsOf("a", { untilAt: 1025 });
  expect(Object.keys(only).sort()).toEqual(["events", "events_more", "events_range", "id", "versions"]);
  expect(only.events.map((e) => e.text)).toEqual(["a2", "a1", "a0"]);
  expect(only.events_range).toEqual({ oldest: 1, newest: 5 });
  expect(only.versions).toEqual({ events: 5, event_edits: 0 });
  expect((await den.eventDesk.eventsOf("a", { after: 3, oldestFirst: true })).events.map((e) => e.seq)).toEqual([4, 5]);
  expect((await den.eventDesk.get("a", { untilAt: 1000 })).events.map((e) => e.text)).toEqual(["a0"]);
  // 記録にない id は not_found
  await expect(den.eventDesk.eventsOf("nope")).rejects.toMatchObject({ code: "not_found" });
});

test("turnOn・turnOff・split は記録と前のセッションの記録を返さず、記録が多くても数千字に収まる", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  for (let i = 0; i < 200; i++) h.events!.add("a", { at: 1000 + i, kind: "den", text: `${"長い出来事の本文".repeat(40)}${i}`, tags: ["den"] });
  expect(JSON.stringify(await den.eventDesk.get("a")).length).toBeGreaterThan(30_000);
  const dropped = ["events", "events_more", "events_range", "versions", "sessions"];
  const on = await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const off = await den.powerDesk.turnOff("a");
  for (const result of [on, worker, off]) {
    for (const key of dropped) expect(result).not.toHaveProperty(key);
    expect(result).toHaveProperty("context_usage");
    expect(result).toHaveProperty("compactions");
    expect(JSON.stringify(result).length).toBeLessThan(3_000);
  }
  expect(on.id).toBe("a");
  expect(off.state).toBe("offline");
});

test("ひと眠りの戻り値は記録と前のセッションの記録を持たない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const record = stateOf(den).core.store.get("a")!;
  record.napDelivered = record.sessionId!;
  const after = await den.napDesk.oyasumi("a", "続き");
  for (const key of ["events", "events_more", "events_range", "versions", "sessions"]) expect(after).not.toHaveProperty(key);
  expect(after.session_id).not.toBe(null);
});

test("limit は返す記録の件数を決め、events_more は残りがあるかを返す", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  for (let i = 0; i < 8; i++) h.events!.add("a", { at: 1000 + i * 10, kind: "den", text: `a${i}`, tags: ["den"] });
  const newest = await den.eventDesk.eventsOf("a", { limit: 3 });
  expect(newest.events.map((e) => e.text)).toEqual(["a7", "a6", "a5"]);
  expect(newest.events_more).toBe(true);
  expect((await den.eventDesk.eventsOf("a", { before: 6, limit: 2 })).events.map((e) => e.seq)).toEqual([5, 4]);
  const asc = await den.eventDesk.eventsOf("a", { after: 5, oldestFirst: true, limit: 5 });
  expect(asc.events.map((e) => e.seq)).toEqual([6, 7, 8]);
  expect(asc.events_more).toBe(false);
  expect((await den.eventDesk.eventsOf("a", { untilAt: 1035, limit: 2 })).events.map((e) => e.text)).toEqual(["a3", "a2"]);
  expect((await den.eventDesk.get("a", { limit: 1 })).events.map((e) => e.text)).toEqual(["a7"]);
  // 付けなければ 100 件まで
  expect((await den.eventDesk.eventsOf("a")).events.length).toBe(8);
});

test("atOrder は at の新しい順（同じ at なら seq の大きい順）に返し、oldestFirst とは一緒に使えない", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  // 届いた順（seq）と時刻の順が違う
  for (const [at, text] of [[1000, "a"], [1030, "b"], [1010, "c"], [1030, "d"], [1050, "e"]] as const) h.events!.add("a", { at, kind: "den", text, tags: ["den"] });
  expect((await den.eventDesk.eventsOf("a", { atOrder: true })).events.map((e) => e.text)).toEqual(["e", "d", "b", "c", "a"]);
  // until_at と limit 1 で、その時刻以前で時刻が一番新しい記録を 1 件だけ引く
  const pick = await den.eventDesk.eventsOf("a", { untilAt: 1040, atOrder: true, limit: 1 });
  expect(pick.events.map((e) => e.text)).toEqual(["d"]);
  expect(pick.events_more).toBe(true);
  expect((await den.eventDesk.eventsOf("a", { untilAt: 1020, atOrder: true, limit: 1 })).events.map((e) => e.text)).toEqual(["c"]);
  // 実際に使う混ぜた問い合わせ（人格・メッセージ・リポジトリ）は、階層ごとに索引で引き、表をなめない。並べ替えるのは階層ごとに引いた分（limit 件まで）だけ
  const accesses = (plan: string[]) => plan.filter((detail) => /\bevents\b/.test(detail));
  const byAt = h.events!.listPlan({ persona: "a", repo: "o/a" }, { untilAt: 1040, atOrder: true }, 2);
  // at の順は、人格とリポジトリの記録は (persona, at, seq)、メッセージは送り主・宛先ごとの (…, at, seq) の索引
  expect(accesses(byAt).map((detail) => /USING INDEX (\w+)/.exec(detail)?.[1])).toEqual(["events_persona_at", "events_talk_from_at", "events_talk_to_at", "events_persona_at"]);
  const bySeq = h.events!.listPlan({ persona: "a", repo: "o/a" }, { before: 100 }, 2);
  expect(accesses(bySeq).map((detail) => /USING INDEX (\w+)/.exec(detail)?.[1])).toEqual(["events_persona_seq", "events_talk_from", "events_talk_to", "events_shared_repo"]);
  await expect(den.eventDesk.eventsOf("a", { atOrder: true, oldestFirst: true })).rejects.toMatchObject({ code: "invalid" });
  await expect(den.eventDesk.get("a", { atOrder: true, oldestFirst: true })).rejects.toMatchObject({ code: "invalid" });
});

test("記録を den.db に書けなくても、操作は止めない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const add = h.events!.add.bind(h.events!);
  h.events!.add = () => {
    throw new Error("書けない");
  };
  const off = await den.powerDesk.turnOff("a");
  expect(off.state).toBe("offline");
  await den.powerDesk.turnOn("a");
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toMatchObject({ decision: "deny" });
  h.events!.add = add;
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).not.toContain("オフにした");
});

test("記録を足すだけの操作では personas.json を書かない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const path = join(h.dir, "personas.json");
  const before = await Bun.file(path).text();
  await append("a", "000000a0-session", peer("🔧 dotfiles"));
  await den.tick();
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a");
  expect(await talkOf(den, "a")).toEqual(["🔧 dotfiles からメッセージ"]);
  expect(await Bun.file(path).text()).toBe(before);
});

test("turn_on で同じセッションを再開したら、再開した時刻（自動のひと眠りで使う）を personas.json に書く", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  await failHeartbeats("a");
  const at = h.clock;
  await den.powerDesk.turnOn("a"); // エラーの人格をオンにし直す
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("オンにし直した");
  const saved = (await Bun.file(join(h.dir, "personas.json")).json()) as Array<{ id: string; resumed?: { sessionId: string; at: number } }>;
  expect(saved.find((row) => row.id === "a")?.resumed).toEqual({ sessionId: "000000a0-session", at: expect.any(Number) });
  expect(saved.find((row) => row.id === "a")!.resumed!.at).toBeGreaterThanOrEqual(at);
});
