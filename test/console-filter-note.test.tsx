// 標準フィルターとログフィルターの但し書きを、一覧を読めたときだけ出すことを、ヘッドレス DOM（happy-dom）で確かめる（console/FilterView.tsx）。
import { openConsole, press, until, useConsoleDom } from "./console-dom.tsx";
import { describe, expect, test } from "bun:test";
import { recordScene } from "./panel/scenes.mjs";
import { CUSTOM, ENTRIES, IDLE, LOG_TOOLS } from "./panel/shots-filter.mjs";

useConsoleDom();

type Den = { call(tool: string, input: unknown, signal?: AbortSignal): unknown };
type Install = (den: Den) => unknown;

const PAGES = [
  { page: "std", title: "標準フィルター", tool: "list_filters", note: "sfRo", body: "sfBody", query: "sfQuery", row: "#sfBody [data-sf-key]", none: "当たるフィルターはありません", payload: { entries: ENTRIES, off: [], off_error: null } },
  { page: "log", title: "ログフィルター", tool: "list_log_filter", note: "lgRo", body: "lgBody", query: "lgQuery", row: "#lgBody [data-lg-name]", none: "当たるツール・スキルはありません", payload: { tools: LOG_TOOLS, learned_at: null, learning: false } },
];

for (const p of PAGES) {
  describe(p.title, () => {
    /** 設定のメニューから画面を開く。answer は一覧の読み込みの答え。 */
    const open = async (answer: () => Promise<unknown>) => {
      const fake = () => {
        const w = window as unknown as { __installDen: Install };
        const install = w.__installDen;
        w.__installDen = (den) => install({
          ...den,
          call: (tool, input, signal) => (tool === p.tool ? answer() : tool === "get_custom_filter" ? Promise.resolve({ text: CUSTOM, toml: true, build: IDLE }) : den.call(tool, input, signal)),
        });
      };
      await openConsole({ path: `/r/${recordScene.scope}?view=issues`, scene: recordScene, fakes: [fake] });
      await press("#acctbtn");
      await until(() => document.querySelector("#acctmenu:not([hidden])"), "設定のメニューが開かない");
      await press(p.page === "log" ? "#openLogFilter" : "#openFilter");
      if (p.page === "std") {
        await until(() => document.getElementById("lfText"), "カスタムフィルターが開かない");
        await press("#lfStd");
      }
      await until(() => document.getElementById(p.body), "画面が開かない");
    };
    const note = () => document.getElementById(p.note);
    const text = () => document.getElementById(p.body)?.textContent ?? "";

    test("読み込み中は但し書きを出さず、一覧が届いたら出す", async () => {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      await open(() => promise);
      await until(() => text().includes("読み込んでいます…"), "読み込み中の文が出ない");
      expect(note()).toBeNull();
      resolve(structuredClone(p.payload));
      await until(() => document.querySelector(p.row), "一覧が出ない");
      expect(note()).not.toBeNull();
    });

    test("初めの読み込みに失敗したら、但し書きを出さない", async () => {
      await open(() => Promise.reject({ code: "tool_error", message: "読めません", result: { error: "internal", message: "読めません" } }));
      await until(() => document.querySelector("[data-testid=filter-error]"), "失敗の知らせが出ない");
      expect(note()).toBeNull();
    });

    test("探して 0 件でも但し書きを出す", async () => {
      await open(() => Promise.resolve(structuredClone(p.payload)));
      await until(() => document.querySelector(p.row), "一覧が出ない");
      const input = document.getElementById(p.query) as HTMLInputElement;
      // React は値の書き込みを覚えているので、素の setter で書いてから知らせる
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "zzzz");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await until(() => text().includes(p.none), "0 件の文が出ない");
      expect(note()).not.toBeNull();
    });
  });
}
