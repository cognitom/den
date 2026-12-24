// manager のテスト: トランスクリプトへの書き込みの見張り（#581）。見回りを走らせずに記録が足されること、読み取りがまとまること、見張る先が替わること。
import { beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Manager } from "../src/manager.ts";
import { append, appendSubagent, askedOyasumi, fetchOf, h, manager, peer, profileDir, repo, toolResult, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

const SETTLE = 150;
beforeEach(() => {
  h.watchTranscripts = { settleMs: SETTLE, activityMs: 400 };
});

const A = "000000a0-session";
const B = "000000a1-session";
type Inside = { readTranscript: (...args: unknown[]) => Promise<unknown> };

/** 人格の記録のうち、受けたメッセージの相手の名前（古い順）。`claude agents` を呼ばないよう、記録だけを引く。 */
const heard = async (den: Manager, id: string) =>
  (await den.eventDesk.eventsOf(id)).events.filter((event) => event.scope !== "den" && event.direction === "received").map((event) => event.peer_name).reverse();
const webs = async (den: Manager, id: string) => (await den.eventDesk.eventsOf(id)).events.filter((event) => event.tags.includes("web")).length;

async function until(check: () => boolean | Promise<boolean>, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("届きません");
    await Bun.sleep(10);
  }
}
/** 見張り始めたときの読み取りが済むのを待つ。 */
const settled = () => Bun.sleep(SETTLE * 3);

/** `readTranscript` を呼んだ人格の id を残す。 */
function reads(den: Manager): string[] {
  const inside = den.transcriptDesk as unknown as Inside;
  const original = inside.readTranscript.bind(inside);
  const ids: string[] = [];
  inside.readTranscript = (...args) => {
    ids.push((args[0] as { id: string }).id);
    return original(...args);
  };
  return ids;
}

test("書き込みがあれば、見回りを待たず、claude agents を呼ばずに、その人格の記録だけを足す", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await append("a", A, peer("初め"));
  await append("b", B, peer("b の初め"));
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await settled();
  const ids = reads(den);
  const calls = h.agentsCalls;
  let notified = 0;
  const stop = den.subscribe(() => notified++);
  await append("a", A, peer("次"));
  await until(async () => (await heard(den, "a")).includes("次"));
  await settled();
  stop();
  expect(notified).toBeGreaterThan(0);
  expect(new Set(ids)).toEqual(new Set(["a"]));
  expect(h.agentsCalls).toBe(calls);
});

test("続けて書いても、読み取りはまとめる間に 1 回になり、書き込みが続く間も読む", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await settled();
  const ids = reads(den);
  const start = performance.now();
  let during = 0;
  for (let i = 0; i < 40; i++) {
    await append("a", A, peer(`p${i}`));
    await Bun.sleep(20);
    during = ids.length;
  }
  const spent = performance.now() - start;
  await until(async () => (await heard(den, "a")).includes("p39"));
  expect(during).toBeGreaterThanOrEqual(2);
  expect(ids.length).toBeLessThanOrEqual(Math.ceil(spent / SETTLE) + 1);
});

test("見回りと重なっても、記録は重ならない", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await settled();
  const names = Array.from({ length: 12 }, (_, i) => `p${i}`);
  for (const name of names) {
    await append("a", A, peer(name));
    await Promise.all([den.tick(), Bun.sleep(30)]);
  }
  await settled();
  await den.tick();
  expect((await heard(den, "a")).filter((name) => name !== "初め")).toEqual(names);
});

test("サブエージェントの書き込みも読む（後からできたディレクトリと、入れ子のものも）", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await settled();
  await appendSubagent("a", A, "x1", { agentType: "調査" }, [fetchOf("t1", "https://example.com/1"), toolResult("t1")]);
  await until(async () => (await webs(den, "a")) === 1);
  await appendSubagent("a", A, "x1", { agentType: "調査" }, [fetchOf("t2", "https://example.com/2"), toolResult("t2")]);
  await until(async () => (await webs(den, "a")) === 2);
  await appendSubagent("a", A, "x2", { agentType: "調査" }, [fetchOf("t3", "https://example.com/3"), toolResult("t3")], { dir: "workflows/run1" });
  await until(async () => (await webs(den, "a")) === 3);
  await appendSubagent("a", A, "x2", { agentType: "調査" }, [fetchOf("t4", "https://example.com/4"), toolResult("t4")], { dir: "workflows/run1" });
  await until(async () => (await webs(den, "a")) === 4);
});

test("オフにしたら見張りをやめ、オンにし直すと見張る。ひと眠りの後は新しいセッションを見張る", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await settled();
  await den.powerDesk.turnOff("a");
  const ids = reads(den);
  await append("a", A, peer("オフの間"));
  await settled();
  expect(ids).toEqual([]);
  await den.powerDesk.turnOn("a");
  await until(async () => (await heard(den, "a")).includes("オフの間"));
  await askedOyasumi(den, "a", "引き継ぎ");
  await append("a", B, peer("新しいセッション"));
  await until(async () => (await heard(den, "a")).includes("新しいセッション"));
  await settled();
  ids.length = 0;
  await append("a", A, peer("前のセッション"));
  await settled();
  expect(ids).toEqual([]);
});

test("自動復帰でオンにした人格は、次の見回りを待たず、一覧を読んでプロセスが分かったときから見張る", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await den.tick();
  h.jobs[0]!.pid = null;
  await den.tick(); // claude の立て直しを待つ
  h.clock += 60 * 60_000;
  await den.tick();
  expect(h.jobs[0]!.pid).not.toBeNull();
  await den.personaDesk.list();
  await settled();
  await append("a", A, peer("次"));
  await until(async () => (await heard(den, "a")).includes("次"));
});

test("同じディレクトリを見張るほかの人格がオフになっても、見張り続ける", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  const other = await den.powerDesk.split("a", "調査", "調べる", null);
  await append("a", other.session_id!, peer("担当の初め"));
  await den.powerDesk.turnOff(other.id);
  await settled();
  await append("a", A, peer("次"));
  await until(async () => (await heard(den, "a")).includes("次"));
});

test("トランスクリプトのディレクトリがまだないか作り直されたら、次の見回りから見張る", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", A, peer("初め"));
  await den.tick();
  await settled();
  await append("a", A, peer("次"));
  await until(async () => (await heard(den, "a")).includes("次"));
  await rm(join(profileDir(null), "projects"), { recursive: true });
  await append("a", A, peer("作り直し"));
  await den.tick();
  await settled();
  await append("a", A, peer("作り直しの次"));
  await until(async () => (await heard(den, "a")).includes("作り直しの次"));
});

test("最終活動とコンテキストの使用量は、claude agents を呼ばずに、間隔に 1 回まで読み直す", async () => {
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await settled();
  await Bun.sleep(400);
  const calls = h.agentsCalls;
  const from = den.transcriptDesk.liveActivity().rev;
  const start = performance.now();
  const reply = (i: number) => ({ type: "assistant", timestamp: new Date(900_000 + i).toISOString(), message: { role: "assistant", usage: { input_tokens: 100 + i } } });
  for (let i = 0; i < 40; i++) {
    await append("a", A, reply(i));
    await Bun.sleep(20);
  }
  await until(() => den.transcriptDesk.liveActivity().rows.get("a")?.last_active === 900_039);
  expect(den.transcriptDesk.liveActivity().rows.get("a")).toMatchObject({ session_id: A, context_usage: { tokens: 139, ratio: 0.139 } });
  expect(den.transcriptDesk.liveActivity().rev - from).toBeLessThanOrEqual(Math.ceil((performance.now() - start) / 400) + 1);
  expect(h.agentsCalls).toBe(calls);
  // 一覧の行も同じ値を持つ
  expect((await den.personaDesk.list())[0]).toMatchObject({ last_active: 900_039, context_usage: { tokens: 139 } });
});

test("見張らない den では、見回りだけで読む", async () => {
  h.watchTranscripts = undefined;
  const den = await manager([repo("a")]);
  await append("a", A, peer("初め"));
  await den.powerDesk.turnOn("a");
  await append("a", A, peer("次"));
  await settled();
  expect(await heard(den, "a")).toEqual([]);
  await den.tick();
  expect(await heard(den, "a")).toContain("次");
});
