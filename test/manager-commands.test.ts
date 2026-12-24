// manager のテスト: コマンドの記録と、解析の遅れ・失敗。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import { PARSE_LIMIT_MS } from "../src/transcript/analyze.ts";
import { Manager } from "../src/manager.ts";
import { handle, serveUnix } from "../src/api/server.ts";
import { MAX_PENDING_TOOLS } from "../src/transcript/talk.ts";
import { append, askedOyasumi, bash, bashResult, classifier, decided, errorsOf, h, manager, peer, repo, slowAnalyzer, talkOf, tool, toolResult, transcriptOf, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

// 権限を越えるコマンド

async function commandOf(den: Manager, id: string) {
  return (await den.eventDesk.get(id)).events
    .filter((event) => event.kind === "command" && event.tags.includes("danger"))
    .map(({ text, tags, url, tool, command, failed, tool_use_id }) => ({ text, tags, url: url ?? null, tool, command, failed, tool_use_id }));
}

test("トランスクリプトの行の解析に時間がかかる間も、HTTP の API が応える", async () => {
  const slow = slowAnalyzer();
  h.analyzer = slow;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", bash("s1", "sudo ls SLOW5000"), bashResult("s1", ""));
  const socket = join(h.dir, "den.sock");
  const server = serveUnix(socket, 10, (request) => handle(den, request));
  try {
    const started = Date.now();
    const tick = errorsOf(() => den.tick());
    await Bun.sleep(200);
    const list = await fetch("http://den/personas", { unix: socket });
    expect(list.status).toBe(200);
    // 行の打ち切り（1 秒）を待たずに応える。並列で走らせても収まるよう、打ち切りの上限そのものと比べる
    expect(Date.now() - started).toBeLessThan(PARSE_LIMIT_MS);
    await tick;
    expect((await commandOf(den, "a")).map(({ text }) => text)).toEqual(["解析に時間のかかるコマンドを実行"]);
  } finally {
    server.stop(true);
    slow.close();
  }
}, 15000);

test("トランスクリプトの解析が動いていなければ、GET /health の parser で知らせ、読めたら戻す", async () => {
  const stuck = slowAnalyzer(new URL("./stuck-parse-worker.ts", import.meta.url).href);
  h.analyzer = stuck;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", bash("s1", "sudo ls"));
  try {
    const health = async () => (await handle(den, new Request("http://den/health"))).json();
    expect(await health()).toEqual({ ok: true, parser: { ok: true }, transcripts: [] });
    const logs = await errorsOf(() => den.tick());
    expect(logs).toEqual(["talk: 解析の Worker が動いていません（Worker が始まりません）", "talk: a のトランスクリプトを読めませんでした: トランスクリプトを解析できません: Worker が始まりません"]);
    expect(await health()).toMatchObject({
      ok: true,
      parser: { ok: false, error: "Worker が始まりません" },
      transcripts: [{ persona: "a", error: "トランスクリプトを解析できません: Worker が始まりません" }],
    });
    // 読み取り位置は進めない
    expect(h.events!.mark("a")?.offset).toBe(0);
  } finally {
    stuck.close();
  }
}, 10000);

test("トランスクリプトの解析に時間のかかる行・例外の行を飛ばして後ろの記録を検出し、読み取り位置を進め、飛ばした行をログに残す", async () => {
  const slow = slowAnalyzer();
  h.analyzer = slow;
  try {
    const den = await manager([repo("a")]);
    await den.powerDesk.turnOn("a");
    const rows = [bash("s1", "sudo ls SLOW5000"), bash("s2", "sudo THROW"), bash("s3", "sudo whoami"), bashResult("s1", ""), bashResult("s3", "")];
    await append("a", "000000a0-session", ...rows);
    const logs = await errorsOf(() => den.tick());
    expect((await commandOf(den, "a")).map(({ text, tags, tool_use_id }) => ({ text, tags, tool_use_id }))).toEqual([
      { text: "sudo を実行", tags: ["shell", "danger"], tool_use_id: "s3" },
      { text: "解析に時間のかかるコマンドを実行", tags: ["shell", "danger"], tool_use_id: "s1" },
    ]);
    expect(h.events!.mark("a")?.offset).toBe(Bun.file(transcriptOf("a", "000000a0-session")).size);
    const second = Buffer.byteLength(JSON.stringify(rows[0])) + 1;
    expect(logs).toEqual([
      "talk: a のトランスクリプトの 0 バイト目の行を読むのに時間がかかるため、コマンドを解析せずに読み直しました",
      `talk: a のトランスクリプトの ${second} バイト目の行を例外のため飛ばしました（Error: 壊れた入力）`,
    ]);
  } finally {
    slow.close();
  }
}, 15000);

test("1 回の見回りで解析に使う時間を超えたら、読んだ行の所までの位置を残し、続きは次の見回りで読む。打ち切った行は覚えて、次は待たずに読む", async () => {
  const slow = slowAnalyzer();
  h.analyzer = slow;
  h.talkBudget = 300;
  try {
    const den = await manager([repo("a")]);
    await den.powerDesk.turnOn("a");
    const rows = [bash("s0", "ls"), bash("s1", "sudo a SLOW5000"), bashResult("s1", ""), bash("s2", "sudo b"), bashResult("s2", "")];
    await append("a", "000000a0-session", ...rows);
    const second = Buffer.byteLength(JSON.stringify(rows[0])) + 1;
    // 1 回目: 2 行目を打ち切ったときには時間を使い切っているので、読み直さずに区切り（頭）の位置で止める。打ち切った行を覚える
    await errorsOf(() => den.tick());
    expect(h.events!.mark("a")).toMatchObject({ offset: 0, slow: [second] });
    // 2 回目: 覚えた行は 1 秒待たずにコマンドを解析せずに読み、最後まで読む
    const started = Date.now();
    const logs = await errorsOf(() => den.tick());
    expect(Date.now() - started).toBeLessThan(PARSE_LIMIT_MS);
    expect(h.events!.mark("a")?.offset).toBe(Bun.file(transcriptOf("a", "000000a0-session")).size);
    expect(h.events!.mark("a")?.slow).toBeUndefined();
    expect(logs).toEqual([`talk: a のトランスクリプトの ${second} バイト目の行を読むのに時間がかかるため、コマンドを解析せずに読み直しました`]);
    expect((await commandOf(den, "a")).map(({ text, tool_use_id }) => ({ text, tool_use_id }))).toEqual([
      { text: "sudo を実行", tool_use_id: "s2" },
      { text: "解析に時間のかかるコマンドを実行", tool_use_id: "s1" },
    ]);
  } finally {
    slow.close();
  }
}, 20000);

test("時間を使い切ったら、残りの人格は次の見回りに回す。読み始める人格を見回りごとにずらし、毎回誰かは 1 行進む（区切りを待たずに止める）", async () => {
  h.talkBudget = 0;
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  const rows = [bash("s1", "sudo a"), bashResult("s1", "")];
  await append("a", "000000a0-session", ...rows);
  await append("b", "000000a1-session", ...rows);
  const first = Buffer.byteLength(JSON.stringify(rows[0])) + 1;
  const offsets = () => [h.events!.mark("a")?.offset, h.events!.mark("b")?.offset];
  await den.tick();
  expect(offsets()).toEqual([first, 0]);
  await den.tick();
  expect(offsets()).toEqual([first, first]);
  await den.tick();
  await den.tick();
  const end = first + Buffer.byteLength(JSON.stringify(rows[1])) + 1;
  expect(offsets()).toEqual([end, end]);
  expect((await commandOf(den, "a")).map(({ tool_use_id }) => tool_use_id)).toEqual(["s1"]);
  expect((await commandOf(den, "b")).map(({ tool_use_id }) => tool_use_id)).toEqual(["s1"]);
});

test("記録にしない読み取り（初めて読む人格）を途中で止めたら、続きも記録にせず、結果を待っている呼び出しを引き継ぐ", async () => {
  h.talkBudget = 0;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // 位置の記録を消して、初めて読む人格にする
  h.events!.putMark("a", null);
  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", bash("s1", "sudo a"), bash("s2", "ls"), bashResult("s1", ""));
  await again.tick();
  expect(h.events!.mark("a")).toMatchObject({ quiet: true, rules: { s1: [{ rule: "elevate" }] } });
  await again.tick();
  expect(h.events!.mark("a")).toMatchObject({ quiet: true, tools: { s1: { tool: "Bash" }, s2: { tool: "Bash" } } });
  await again.tick();
  // 読み終えたら、記録にしない読み取りを終える。過去の呼び出しは記録にしない
  expect(h.events!.mark("a")?.quiet).toBeUndefined();
  expect(h.events!.mark("a")?.rules).toEqual({});
  expect(await commandOf(again, "a")).toEqual([]);
});

test("見回りでトランスクリプトを読めない失敗のログは、同じ人格で同じ失敗が続くあいだは一定の間隔（10 分）でだけ出す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const write = h.events!.addFromTranscript.bind(h.events!);
  const fail = () => {
    h.events!.addFromTranscript = () => {
      throw new Error("書けない");
    };
  };
  fail();
  await append("a", "000000a0-session", bash("s1", "sudo ls"));
  expect(await errorsOf(async () => (await den.tick(), await den.tick()))).toEqual(["talk: a のトランスクリプトを読めませんでした: 書けない"]);
  // 読めていない人格と理由は、GET /health の transcripts で返す（den doctor が見る）
  const health = async () => (await (await handle(den, new Request("http://den/health"))).json()) as { transcripts: unknown };
  expect((await health()).transcripts).toEqual([{ persona: "a", error: "書けない", since: expect.any(Number) }]);
  // 読めたら覚えた失敗を消し、また失敗したら出す
  h.events!.addFromTranscript = write;
  expect(await errorsOf(() => den.tick())).toEqual([]);
  expect((await health()).transcripts).toEqual([]);
  fail();
  await append("a", "000000a0-session", bash("s2", "sudo ls"));
  expect(await errorsOf(() => den.tick())).toEqual(["talk: a のトランスクリプトを読めませんでした: 書けない"]);
  // 同じ理由が続くあいだは始まった時刻を残し、理由が変わったら今の時刻にし直す
  const since = async () => ((await health()).transcripts as Array<{ since: number }>)[0]!.since;
  const first = await since();
  await Bun.sleep(5);
  await errorsOf(() => den.tick());
  expect(await since()).toBe(first);
  h.events!.addFromTranscript = () => {
    throw new Error("database or disk is full");
  };
  await errorsOf(() => den.tick());
  expect((await health()).transcripts).toEqual([{ persona: "a", error: "database or disk is full", since: expect.any(Number) }]);
  expect(await since()).toBeGreaterThan(first);
  // オフにした人格は読み直さないので、読めなかった記録を消す
  await den.powerDesk.turnOff("a");
  await errorsOf(() => den.tick());
  expect((await health()).transcripts).toEqual([]);
});

test("sudo・nsenter・docker exec・強い権限の docker run を、command の記録にする。1 つのコマンドで複数当てはまれば、それぞれを出す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("s1", "sudo apt-get install -y jq"),
    bashResult("s1", "done"),
    bash("s2", "nsenter -t 1 -m -u -i -n -p sh"),
    bashResult("s2", ""),
    bash("s3", "docker exec -it web sh"),
    bashResult("s3", ""),
    bash("s4", "docker run --rm --privileged --pid=host -v /:/host alpine chroot /host"),
    bashResult("s4", ""),
    bash("s5", "cd /tmp && sudo -u root docker exec web ls | grep x"),
    bashResult("s5", ""),
  );
  await den.tick();
  expect(await commandOf(den, "a")).toEqual([
    { text: "docker exec を実行", tags: ["docker", "danger"], url: null, tool: "Bash", command: "cd /tmp && sudo -u root docker exec web ls | grep x", failed: 0, tool_use_id: "s5" },
    { text: "sudo を実行", tags: ["shell", "danger"], url: null, tool: "Bash", command: "cd /tmp && sudo -u root docker exec web ls | grep x", failed: 0, tool_use_id: "s5" },
    {
      text: "docker run（--privileged、--pid=host、/ をマウント）を実行",
      tags: ["docker", "danger"],
      url: null,
      tool: "Bash",
      command: "docker run --rm --privileged --pid=host -v /:/host alpine chroot /host",
      failed: 0,
      tool_use_id: "s4",
    },
    { text: "docker exec を実行", tags: ["docker", "danger"], url: null, tool: "Bash", command: "docker exec -it web sh", failed: 0, tool_use_id: "s3" },
    { text: "nsenter を実行", tags: ["shell", "danger"], url: null, tool: "Bash", command: "nsenter -t 1 -m -u -i -n -p sh", failed: 0, tool_use_id: "s2" },
    { text: "パッケージを入れた（apt-get）", tags: ["shell", "danger"], url: null, tool: "Bash", command: "sudo apt-get install -y jq", failed: 0, tool_use_id: "s1" },
    { text: "sudo を実行", tags: ["shell", "danger"], url: null, tool: "Bash", command: "sudo apt-get install -y jq", failed: 0, tool_use_id: "s1" },
  ]);
  const event = (await den.eventDesk.get("a")).events[0]!;
  expect(event.at).toBe(800_000);
  expect(event.description).toBe("説明");
  expect(event.session_id).toBe("000000a0-session");
});

test("権限を越えるコマンドの全文は、秘密を伏せて持つ。結果を待っている呼び出しにも伏せたものだけを残す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const command = [
    "TOKEN=abc123 sudo -E curl -H 'Authorization: Bearer xyz789' --password hunter2",
    "https://user:pw0rd@example.com/x ghp_SECRETVALUE",
  ].join(" ");
  await append("a", "000000a0-session", bash("s1", command));
  await den.tick();
  const mark = JSON.stringify(h.events!.mark("a"));
  for (const secret of ["abc123", "xyz789", "hunter2", "pw0rd", "ghp_SECRETVALUE"]) expect(mark).not.toContain(secret);
  await append("a", "000000a0-session", bashResult("s1", ""));
  await den.tick();
  const [found] = await commandOf(den, "a");
  expect(found?.text).toBe("sudo を実行");
  expect(found?.command).toBe("TOKEN=*** sudo -E curl -H 'Authorization: ***' --password *** https://***@example.com/x ***");
});

test("失敗したものも出し、権限の判断やフックで止められたものは出さない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("s1", "sudo systemctl restart nginx"),
    bashResult("s1", "", "sudo: a password is required", 1),
    bash("s2", "sudo rm -rf /var/x"),
    decided("s2", classifier),
    bash("s3", "docker exec web sh"),
    decided("s3", { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse" }),
    bash("s4", "sudo ls"),
  );
  await den.tick();
  expect((await commandOf(den, "a")).map(({ text, failed, tool_use_id }) => ({ text, failed, tool_use_id }))).toEqual([{ text: "sudo を実行", failed: 1, tool_use_id: "s1" }]);
});

test("docker compose exec、引用符の中、ヒアドキュメントの内容、コメント、強い権限でない docker run は記録にしない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("s1", "docker compose exec web sh"),
    bashResult("s1", ""),
    bash("s2", `echo "sudo rm -rf /" && grep 'docker exec' notes.md`),
    bashResult("s2", ""),
    bash("s3", "cat <<'EOF' > doc.md\nsudo apt install x\ndocker run --privileged x\nEOF"),
    bashResult("s3", ""),
    bash("s4", "ls # sudo nsenter"),
    bashResult("s4", ""),
    bash("s5", "docker run --rm -v /tmp:/tmp -v ./:/src alpine sudo ls"),
    bashResult("s5", ""),
    bash("s6", "gh issue create --title 'sudo を使う' --body 'docker exec web sh'"),
    bashResult("s6", "https://github.com/o/a/issues/1"),
  );
  await den.tick();
  expect(await commandOf(den, "a")).toEqual([]);
});

test("$( … ) の中と、頭の FOO=bar の後ろも見る", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", bash("s1", "out=$(sudo cat /etc/shadow)"), bashResult("s1", ""), bash("s2", "DOCKER_HOST=x docker exec web ls"), bashResult("s2", ""));
  await den.tick();
  expect((await commandOf(den, "a")).map(({ text }) => text)).toEqual(["docker exec を実行", "sudo を実行"]);
});

test("権限を越えるコマンドの呼び出しと結果が別の見回りに分かれても、起動し直しても、結果が届いたら出す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", bash("s1", "sudo ls"));
  await den.tick();
  expect(await commandOf(den, "a")).toEqual([]);
  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", bashResult("s1", ""));
  await again.tick();
  expect((await commandOf(again, "a")).map(({ text, command }) => ({ text, command }))).toEqual([{ text: "sudo を実行", command: "sudo ls" }]);
});

test("結果の届かない権限を越えるコマンドは、ツールの呼び出しと同じ数を超えたら古いものから捨てる", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const calls = Array.from({ length: MAX_PENDING_TOOLS + 1 }, (_, i) => bash(`s${i}`, "sudo ls"));
  await append("a", "000000a0-session", ...calls);
  await den.tick();
  const pending = h.events!.mark("a")!.rules;
  expect(Object.keys(pending).length).toBe(MAX_PENDING_TOOLS);
  expect(pending.s0).toBeUndefined();
  await append("a", "000000a0-session", bashResult("s0", ""), bashResult(`s${MAX_PENDING_TOOLS}`, ""));
  await den.tick();
  expect((await commandOf(den, "a")).map(({ tool_use_id }) => tool_use_id)).toEqual([`s${MAX_PENDING_TOOLS}`]);
});

test("初めて読む人格の過去の分と、人格の記録に混ざったサブエージェントの行の権限を越えるコマンドは記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", bash("s1", "sudo ls"), bashResult("s1", ""), bash("s2", "sudo ls"));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await commandOf(den, "a")).toEqual([]);
  await append(
    "a",
    "000000ff-session",
    bashResult("s2", ""),
    tool("s3", "Bash", { command: "sudo ls" }, true),
    toolResult("s3", "", false, true),
    bash("s4", "nsenter -t 1 sh"),
  );
  await den.tick();
  expect(await commandOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", bashResult("s4", ""));
  await den.tick();
  expect((await commandOf(den, "a")).map(({ text }) => text)).toEqual(["nsenter を実行"]);
});

test("担当を増やした、ひと眠りした は den と important のタグ。ほかの den の記録は den だけ", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.split("a", "まっさら", "", null);
  await askedOyasumi(den, "a", "続き");
  const events = (await den.eventDesk.get("a")).events.map(({ text, tags, url }) => ({ text, tags, url: url ?? null }));
  expect(events.filter((event) => event.tags.includes("important"))).toEqual([
    { text: "ひと眠りした（前のセッション 000000a0）", tags: ["den", "important"], url: "https://claude.ai/code/session_000000a0" },
    { text: "「まっさら」を増やした", tags: ["den", "important"], url: null },
  ]);
  expect(events.find((event) => event.text === "新しいセッションを始めた")?.tags).toEqual(["den"]);
});

test("オフラインの人格のトランスクリプトは読まない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
});
