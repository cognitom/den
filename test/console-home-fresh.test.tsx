// ホームの列（タイムラインと issue の列）が、den の変化の通知を逃しても古いまま残らないことを、ヘッドレス DOM で確かめる。
// 裏から戻したとき、画面を移ってつなぎ直したとき、読み直しが続けて失敗したか返事が来ないとき、端末の offline の合図だけが届いたときに、
// den に次の変化がなくても（通知をもう送らずに）新しくなることを見る。
import { openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { afterEach, describe, expect, test } from "bun:test";
import { repoIssuesScene } from "./panel/scenes.mjs";

useConsoleDom();

const { newQueryClient } = await import("../console/client.ts");
const { HOME_RETRY, readHome } = await import("../console/home-read.ts");

type Den = { call: (tool: string, input: object, signal?: AbortSignal) => unknown; home: () => unknown };
type FakeWindow = { __installDen: (den: Den) => void; __push: () => void; __streams: () => number; DEN_HOME_TIMEOUT?: number };
const fakeWindow = window as unknown as FakeWindow;

const TIMELINE = "list_timeline", ISSUES = "list_working_issues";
const base = repoIssuesScene.payloads.issues[0]!;
/** 代用品の den のホームの内容。word は今の内容の印で、タイムラインの記録と issue のタイトルに入る。 */
const den = { word: "", rev: 1, reads: [] as string[], fail: 0, hang: 0 };

/** 代用品の den のホームの読み込みを、den の内容で答えさせる。fail は失敗させる残りの回数、hang は返事をしない残りの回数（ツールごと）。 */
function fakeHome() {
  const install = fakeWindow.__installDen;
  const left: Record<string, { fail: number; hang: number; rev: number }> = {};
  fakeWindow.__installDen = (real) =>
    install({
      ...real,
      home: () => ({ events: den.rev }),
      call(tool, input, signal) {
        if (tool !== TIMELINE && tool !== ISSUES) return real.call(tool, input, signal);
        den.reads.push(tool);
        const l = left[tool]?.rev === den.rev ? left[tool]! : (left[tool] = { fail: den.fail, hang: den.hang, rev: den.rev });
        if (l.fail-- > 0) throw { code: "server_unavailable", message: "den に届きません（試し）" };
        if (l.hang-- > 0) return new Promise(() => {});
        const event = { ...base.events[0]!, seq: 2000 + den.rev, text: `記録 ${den.word}` };
        return tool === TIMELINE ? { events: [event], more: false } : { issues: [{ ...base, title: `イシュー ${den.word}` }] };
      },
    });
}

/** 画面の裏表を替える（ブラウザと同じく、document から window へ上がる visibilitychange を送る）。 */
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

afterEach(() => {
  setHidden(false);
  window.dispatchEvent(new Event("online"));
  delete fakeWindow.DEN_HOME_TIMEOUT;
});

const link = () => document.querySelector("[data-testid=console]")?.getAttribute("data-link");
const shows = (word: string) => {
  const text = document.body.textContent ?? "";
  return text.includes(`イシュー ${word}`) && text.includes(`記録 ${word}`);
};
const count = (tool: string) => den.reads.filter((t) => t === tool).length;

async function open(path = "/", word = "前") {
  Object.assign(den, { word: "前", rev: 1, reads: [], fail: 0, hang: 0 });
  await openConsole({ path, scene: repoIssuesScene, fakes: [fakeHome] });
  await until(() => link() === "open", "den につながらない");
  if (path === "/") await until(() => shows(word), "ホームが出ない");
}
/** den の内容を替え、変化の通知を 1 回だけ送る。 */
function change(patch: Partial<typeof den>) {
  Object.assign(den, { word: "後", rev: den.rev + 1, ...patch });
  fakeWindow.__push();
}

test("ページを開いて最初につないだときは、ホームを読み直さない", async () => {
  await open();
  await settle(200);
  // StrictMode が部品を 2 度置くので、描いたときに 2 回ずつ読む。つながったときには読まない
  expect([count(TIMELINE), count(ISSUES)]).toEqual([2, 2]);
});

test("裏に回している間に変わったら、表に戻したときに読み直す", async () => {
  await open();
  setHidden(true);
  await until(() => fakeWindow.__streams() === 0, "裏に回しても切れない");
  Object.assign(den, { word: "後", rev: 2 });
  setHidden(false);
  await until(() => shows("後"), "表に戻してもホームが古いまま");
});

test("裏で開いたページも、表に出したときに読み直す", async () => {
  Object.assign(den, { word: "前", rev: 1, reads: [], fail: 0, hang: 0 });
  setHidden(true);
  await openConsole({ path: "/", scene: repoIssuesScene, fakes: [fakeHome] }).catch(() => {});
  await until(() => shows("前"), "裏で開いたホームが出ない");
  Object.assign(den, { word: "後", rev: 2 });
  setHidden(false);
  await until(() => shows("後"), "表に出してもホームが古いまま");
});

test("画面を移ってつなぎ直している間に変わったら、つながったときに読み直す", async () => {
  await open();
  // ホームからリポジトリの画面へ移ると、つなぎ直す。つなぎ直しは今のリビジョンから始まるので、間の変化は通知されない
  Object.assign(den, { word: "後", rev: 2 });
  await press("#navRepos [data-nav-repo]");
  await until(() => location.pathname !== "/" && link() === "open", "リポジトリの画面でつながらない");
  history.back();
  await until(() => location.pathname === "/" && shows("後"), "戻ってもホームが古いまま");
});

describe("読み直しが通らないとき", () => {
  test("続けて失敗しても、前の内容を出したまま、読めるまでやり直す", async () => {
    await open();
    change({ fail: 3 });
    await until(() => count(ISSUES) >= 3, "読み直しをやり直さない", 8000);
    expect(shows("前")).toBe(true);
    await until(() => shows("後"), "読み直しが失敗した後、ホームが古いまま", 12_000);
  }, 25_000);

  test("返事が来なければ、時間を限って止めてやり直す", async () => {
    await open();
    fakeWindow.DEN_HOME_TIMEOUT = 100;
    change({ hang: 2 });
    await until(() => shows("後"), "返事が来ないまま、ホームが古いまま", 8000);
  }, 15_000);

  test("一度も読めていなければ、読めなかったことを出し、読めたら替える", async () => {
    Object.assign(den, { word: "前", rev: 1, reads: [], fail: 2, hang: 0 });
    await openConsole({ path: "/", scene: repoIssuesScene, fakes: [fakeHome] });
    await until(() => document.body.textContent?.includes("対応中の issue を読み込めませんでした。den に届きません（試し）"), "読めなかったことを出さない");
    await until(() => shows("前"), "読めるようになっても出ない", 8000);
    expect(document.body.textContent).not.toContain("読み込めませんでした");
  }, 15_000);
});

describe("やり直すかは、失敗の種類で決める", () => {
  /** 1 回目を code で失敗させ、2 回目は答える den から読む。 */
  const readAfter = (code: "needs_reauth" | "tool_error" | "upstream_error") => {
    let calls = 0;
    const port = {
      call: async () => {
        if (++calls === 1) throw { code, message: "試し" };
        return { payload: "読めた" };
      },
    } as unknown as Parameters<typeof readHome>[0];
    const read = newQueryClient().fetchQuery({ queryKey: ["home", code], queryFn: ({ signal }) => readHome<string>(port, ISSUES, {}, signal), ...HOME_RETRY });
    return { read, calls: () => calls };
  };

  for (const code of ["needs_reauth", "tool_error"] as const) test(`${code} ではやり直さない`, async () => {
    const { read, calls } = readAfter(code);
    expect(await read.catch((e: unknown) => e)).toMatchObject({ code });
    expect(calls()).toBe(1);
  });

  test("upstream_error ではやり直す", async () => {
    const { read, calls } = readAfter("upstream_error");
    expect(await read).toBe("読めた");
    expect(calls()).toBe(2);
  });
});

test("端末の offline の合図だけが届いて online が来なくても、変化の通知で読み直す", async () => {
  await open();
  window.dispatchEvent(new Event("offline"));
  change({});
  await until(() => shows("後"), "offline の合図の後、ホームが古いまま");
});
