// 通信が不安定でも、マージ権のスイッチ・質問・担当の記録・イシューのログが、古いまま・押せないまま残らないことを、ヘッドレス DOM で確かめる（#1479）。
// 画面の部品は描かず、den から読む・送るフックだけを、答え方を替えられる den で動かす。1 秒以上の待ち（時間の上限とやり直しの間）は 1/100 に縮める。
import { useConsoleDom } from "./console-dom.tsx";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { newQueryClient } from "../console/client.ts";
import { PortContext, useInbox } from "../console/data.ts";
import { type FullQuestion, type Merge, type Persona, type PersonaList, keys } from "../console/den.ts";
import { useQuestions } from "../console/home-data.ts";
import { issueKeys, useIssueLog } from "../console/issue-data.ts";
import { useMergeMode, useTeam } from "../console/members-data.ts";
import type { Port, PortError } from "../console/port.ts";
import { applyEvent } from "../console/stream.ts";
import { mergeLocks, useMergeStep, useWorking } from "../console/work-data.ts";

useConsoleDom();

type Call = { tool: string; input: Record<string, unknown>; aborted: () => boolean };
/** den の答え方。返した値が答え、投げれば失敗、NEVER は返事をしない。 */
type Answer = (call: Call) => unknown;
const NEVER = new Promise<never>(() => {});
const fail = (code: PortError["code"]): never => {
  throw { code, message: "試し" };
};

let calls: Call[] = [];
let answer: Answer = () => NEVER;
const port: Port = {
  async call<T>(tool: string, input: object = {}, { signal }: { signal?: AbortSignal } = {}) {
    const call: Call = { tool, input: input as Record<string, unknown>, aborted: () => !!signal?.aborted };
    calls.push(call);
    return { payload: (await answer(call)) as T };
  },
  stream: () => NEVER,
  logout: async () => {},
};

const realTimeout = globalThis.setTimeout;
let root: ReturnType<typeof createRoot> | null = null;
let client: QueryClient;
beforeEach(() => {
  calls = [];
  client = newQueryClient();
  globalThis.setTimeout = ((fn: () => void, ms = 0, ...rest: unknown[]) => realTimeout(fn, ms >= 1000 ? ms / 100 : ms, ...rest)) as typeof setTimeout;
});
afterEach(() => {
  root?.unmount();
  root = null;
  client.clear();
  globalThis.setTimeout = realTimeout;
  onlineManager.setOnline(true);
  document.body.innerHTML = "";
});

/** フックを 1 つ動かす。now() は最後に描いたときの値、draw は渡す値を替えて描き直す。 */
function run<P, R>(hook: (props: P) => R, props: P) {
  root?.unmount();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  let last: R;
  const Probe = ({ at }: { at: P }) => {
    last = hook(at);
    return null;
  };
  const draw = (at: P) => root!.render(createElement(PortContext.Provider, { value: port }, createElement(QueryClientProvider, { client }, createElement(Probe as (p: { at: P }) => null, { at }))));
  draw(props);
  return { now: () => last, draw };
}
const wait = (ms: number) => new Promise((r) => realTimeout(r, ms));
/** fn が真を返すまで、縮めない時計で 3 秒まで待つ（console-dom.tsx の until は、上限も 1/100 に縮む）。 */
async function until(fn: () => unknown, what: string): Promise<void> {
  const end = performance.now() + 3000;
  while (!fn()) {
    if (performance.now() > end) throw new Error(what);
    await wait(5);
  }
}

describe("マージ権の付け外し", () => {
  const none: Merge = { mode: "none", issues: [], rev: 1 };
  const persona = { id: "den", repo: "den", state: "online", merge: none } as unknown as Persona;
  const failures: string[] = [];
  const kinds = [
    { name: "足し外し（useMergeStep）", start: () => { const h = run(() => useMergeStep((t) => failures.push(t)), null); return { ready: () => !!h.now(), push: () => h.now().step("den", none, 5, true) }; } },
    { name: "切り替え（useMergeMode）", start: () => { const h = run(() => useMergeMode(), null); return { ready: () => !!h.now(), push: () => h.now().choose(persona, "all", false) }; } },
  ];
  for (const { name, start } of kinds) {
    test(`${name}は、offline の合図の後でも送る`, async () => {
      answer = () => ({ mode: "all", issues: [], rev: 2 });
      const h = start();
      await until(h.ready, "描かない");
      onlineManager.setOnline(false);
      h.push();
      await until(() => calls.length === 1, "offline の合図の後、送らない");
      await until(() => !mergeLocks.has("den"), "送り終えても錠が外れない");
    });

    test(`${name}は、den が返事をしなければ時間を限って止め、また押せる`, async () => {
      answer = () => NEVER;
      const h = start();
      await until(h.ready, "描かない");
      h.push();
      await until(() => calls.length === 1, "送らない");
      await until(() => !mergeLocks.has("den"), "返事がないまま、錠が外れない");
      expect(calls[0]!.aborted()).toBe(true);
      await wait(20);
      h.push();
      await until(() => calls.length === 2, "また押しても送らない");
      await until(() => !mergeLocks.has("den"), "2 回目の錠が外れない");
    });
  }
  // 前のテストで錠が残っても、次のテストに持ち越さない
  afterEach(() => mergeLocks.free("den"));
});

test("ホームを読み直している途中に変化の通知が続いても、取り消さずに読み終え、その後に 1 回だけ読み直す", async () => {
  let word = "前";
  const waiting: (() => void)[] = [];
  answer = () => ({ issues: [{ repo: "den", issue: 1, title: word }] });
  const h = run(() => useWorking(true), null);
  const title = () => (h.now()?.data?.[0] as { title?: string } | undefined)?.title;
  await until(() => title() === "前", "読まない");
  calls = [];
  answer = () => {
    const got = { issues: [{ repo: "den", issue: 1, title: word }] };
    return new Promise((resolve) => waiting.push(() => resolve(got)));
  };
  word = "途中";
  applyEvent(client, null, "home", {});
  await until(() => waiting.length === 1, "通知で読み直さない");
  word = "後";
  for (let i = 0; i < 3; i++) {
    applyEvent(client, null, "home", {});
    await wait(10);
  }
  expect(calls.length).toBe(1);
  expect(calls[0]!.aborted()).toBe(false);
  waiting[0]!();
  await until(() => title() === "途中", "途中の読みを捨てる");
  await until(() => waiting.length === 2, "読み終えた後に読み直さない");
  waiting[1]!();
  await until(() => title() === "後", "最後の内容にならない");
  await wait(50);
  expect(calls.length).toBe(2);
});

test("担当の画面の記録は、失敗と返事のない読みの後も、前の記録を出したまま読めるまでやり直す", async () => {
  const page = (seq: number) => ({ events: [{ seq, at: seq, kind: "tool", text: `記録 ${seq}` }], more: false });
  answer = () => page(1);
  const h = run(() => useTeam("den"), null);
  const top = () => h.now()?.data?.events[0]?.seq;
  await until(() => top() === 1, "読まない");
  calls = [];
  answer = () => (calls.length <= 3 ? fail("server_unavailable") : calls.length === 4 ? NEVER : page(2));
  void client.invalidateQueries({ queryKey: keys.repo("den") });
  await until(() => calls.length === 4, "失敗した後、やり直さない");
  expect(top()).toBe(1);
  await until(() => top() === 2, "返事がないまま、古いまま");
});

describe("質問", () => {
  const list = (rev: number, started_at = 1) => ({ daemon: { started_at, questions_rev: { den: rev } }, personas: [{ id: "den", repo: "den" }] }) as unknown as PersonaList;
  const ask = (n: number, kind = "question") => ({ id: `#q${n}`, persona: "den", state: "waiting", text: `質問 ${n}`, asked_at: n, kind }) as FullQuestion;
  const reply = (...questions: FullQuestion[]) => ({ personas: [{ id: "den", questions }] });
  const kinds = [
    { name: "ホームと担当の画面（useQuestions）", hook: (l: PersonaList) => useQuestions(l).data },
    { name: "通知の画面（useInbox）", hook: (l: PersonaList) => useInbox(l).items },
  ];
  for (const { name, hook } of kinds) {
    test(`${name}は、読めるまでやり直し、その間は画面を移って戻っても前のカードを出しておく`, async () => {
      const before = [ask(3, "notice"), ask(2, "approval"), ask(1)];
      answer = () => reply(...before);
      let h = run(hook, list(1));
      const ids = () => h.now()?.map((q) => q.id).join();
      await until(() => ids() === "#q3,#q2,#q1", "読まない");
      calls = [];
      let broken = true;
      answer = () => (!broken ? reply(ask(4)) : calls.length === 1 ? NEVER : fail("server_unavailable"));
      h.draw(list(2));
      await until(() => calls.length >= 4, "失敗した後、やり直さない");
      expect(ids()).toBe("#q3,#q2,#q1");
      h = run(hook, list(2));
      await until(() => ids() === "#q3,#q2,#q1", "画面を移って戻ると、前のカードが消える");
      broken = false;
      await until(() => ids() === "#q4", "読めるようになっても古いまま");
    });

    test(`${name}は、den を起動し直してリビジョンが 0 に戻っても、答えを待つ質問を消さない`, async () => {
      answer = () => reply();
      const h = run(hook, list(0));
      const ids = () => h.now()?.map((q) => q.id).join();
      await until(() => calls.length > 0 && ids() === "", "読まない");
      answer = () => reply(ask(1));
      h.draw(list(1));
      await until(() => ids() === "#q1", "質問が出ない");
      calls = [];
      h.draw(list(0, 2));
      await until(() => calls.length > 0, "起動し直した den から読まない");
      await wait(20);
      expect(ids()).toBe("#q1");
    });
  }

  test("通知の画面は、一度も読めていなければ、やり直している間も読めなかったことを伝え、refetch ですぐ読む", async () => {
    answer = () => fail("server_unavailable");
    const h = run((l: PersonaList) => useInbox(l), list(1));
    await until(() => h.now()?.failed && h.now().loaded, "読めなかったことを伝えない");
    answer = () => reply(ask(1));
    h.now().refetch();
    await until(() => h.now().items.length === 1 && !h.now().failed, "読めるようになっても出ない");
  });
});

describe("イシューのログ", () => {
  const page = { issue: 5, repo: "den", events: [{ seq: 9, at: 9, kind: "tool", text: "記録" }], events_more: true };
  for (const code of ["needs_reauth", "tool_error"] as const) {
    test(`${code} では、やり直しを止める`, async () => {
      answer = () => fail(code);
      const h = run(() => useIssueLog("den", 5), null);
      await until(() => h.now()?.failed, "読めなかったことを出さない");
      await wait(300);
      expect(calls.length).toBe(1);
    });

    test(`${code} では、古い記録の読み足しも止め、新しい端を読めたらまた読み足す`, async () => {
      answer = () => page;
      const h = run(() => useIssueLog("den", 5), null);
      await until(() => h.now()?.data, "読まない");
      answer = (c) => (c.input.before === undefined ? page : fail(code));
      calls = [];
      await h.now().older();
      // LOG_WAIT は実際の時計で比べるので、待ちの明けた後の代わりに時計を進める
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 60_000;
        await h.now().older();
        expect(calls.length).toBe(1);
        await client.invalidateQueries({ queryKey: issueKeys.log("den", 5) });
        const read = calls.length;
        await h.now().older();
        expect(calls.length).toBe(read + 1);
      } finally {
        Date.now = realNow;
      }
    });
  }

  /** 引いた読み直し（reload）の結果。1 秒待っても終わらなければ「終わらない」。 */
  const outcome = (reload: Promise<void>) => Promise.race([reload.then(() => "読めた", () => "読めない"), wait(1000).then(() => "終わらない")]);

  test("読み直している途中に通知が届いた後で列を引いても、1 回だけ読み、読めなければ失敗で終わる", async () => {
    answer = () => page;
    const h = run(() => useIssueLog("den", 5), null);
    await until(() => h.now()?.data, "読まない");
    calls = [];
    answer = () => NEVER;
    applyEvent(client, null, "home", {});
    await until(() => calls.length === 1, "通知で読み直さない");
    applyEvent(client, null, "home", {});
    answer = () => fail("server_unavailable");
    expect(await outcome(h.now().reload())).toBe("読めない");
    expect(calls.length).toBe(2);
    expect(calls[0]!.aborted()).toBe(true);
    // 逃した通知の印は残し、次の通知で読み直す
    expect(client.getQueryState(issueKeys.log("den", 5))?.isInvalidated).toBe(true);
    expect(h.now().data?.events.length).toBe(1);
  });

  test("一度も読めていないログを引いて読み直す途中に通知が届いて失敗しても、読めるまでやり直す", async () => {
    answer = () => NEVER;
    const h = run(() => useIssueLog("den", 5), null);
    await until(() => calls.length === 1, "読まない");
    let refuse!: () => void;
    answer = () => new Promise((_, reject) => { refuse = () => reject({ code: "server_unavailable", message: "試し" }); });
    const reload = outcome(h.now().reload());
    await until(() => calls.length === 2, "引いても読まない");
    applyEvent(client, null, "home", {});
    answer = () => (calls.length <= 5 ? fail("server_unavailable") : page);
    refuse();
    expect(await reload).toBe("読めない");
    await until(() => h.now().data, "引いた後、やり直しが止まる");
  });

  test("den に届かないだけなら、読めるまでやり直す", async () => {
    answer = () => (calls.length <= 2 ? fail("server_unavailable") : page);
    const h = run(() => useIssueLog("den", 5), null);
    await until(() => h.now()?.data, "やり直さない");
    expect(calls.length).toBe(3);
  });
});
