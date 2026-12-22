// issue と PR の本文（console/issue-data.ts の useIssueBody）が、人格の書き換え（一覧の rereads の連番）で読み直されることを、ヘッドレス DOM（happy-dom）で確かめる。
import { useConsoleDom } from "./console-dom.tsx";
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { waitFor } from "@testing-library/dom";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { PortContext } from "../console/data.ts";
import { type BodyOf, useIssueBody } from "../console/issue-data.ts";
import type { Port } from "../console/port.ts";

useConsoleDom();

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
});

/** get_issue に、その時の本文で答える den。呼ばれた番号を残す。 */
function fakeDen(bodies: Record<number, string>) {
  const calls: number[] = [];
  const port: Port = {
    async call<T>(tool: string, input?: object) {
      if (tool !== "get_issue") throw new Error(`知らないツール: ${tool}`);
      const n = (input as { issue: number }).issue;
      calls.push(n);
      return { payload: { number: n, kind: n === 3 ? "pull" : "issue", title: `t${n}`, state: "open", url: `https://github.com/o/a/issues/${n}`, body_html: `<p>${bodies[n]}</p>` } as T };
    },
    stream: () => new Promise<void>(() => {}),
    logout: async () => {},
  };
  return { port, calls };
}

function Body({ it }: { it: BodyOf }) {
  const body = useIssueBody("a", it);
  return createElement("div", { id: `body-${it.number}` }, body.data ? body.data.html : "読んでいる");
}

test("人格が本文を書き換えたら（rereads の連番が変わったら）、開いている PR と issue の本文を読み直す", async () => {
  const bodies: Record<number, string> = { 3: "古い PR", 12: "古い本文" };
  const { port, calls } = fakeDen(bodies);
  const client = new QueryClient();
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  const draw = (reread: Record<number, number | null>) =>
    root!.render(
      createElement(
        PortContext.Provider,
        { value: port },
        createElement(
          QueryClientProvider,
          { client },
          createElement(Body, { it: { number: 3, seen: 100, pull: true, reread: reread[3] ?? null } }),
          createElement(Body, { it: { number: 12, seen: 100, pull: false, reread: reread[12] ?? null } }),
        ),
      ),
    );
  const text = (n: number) => document.getElementById(`body-${n}`)?.textContent ?? "";
  draw({});
  await waitFor(() => expect([text(3), text(12)]).toEqual(["<p>古い PR</p>", "<p>古い本文</p>"]));
  expect(calls.sort((a, b) => a - b)).toEqual([3, 12]);
  // 一覧が届き直しても、書き換えの連番がなければ（PR は updated_at も見ないので）読み直さない
  bodies[3] = "新しい PR";
  draw({});
  await Bun.sleep(20);
  expect(text(3)).toBe("<p>古い PR</p>");
  // 人格が PR の本文を書き換え、連番が変わった。その PR だけを読み直す
  calls.length = 0;
  draw({ 3: 5000 });
  await waitFor(() => expect(text(3)).toBe("<p>新しい PR</p>"));
  expect(calls).toEqual([3]);
  // 同じ連番のままなら、もう読まない。issue も、連番が変われば読み直す
  bodies[12] = "新しい本文";
  draw({ 3: 5000, 12: 6000 });
  await waitFor(() => expect(text(12)).toBe("<p>新しい本文</p>"));
  expect(calls).toEqual([3, 12]);
});
