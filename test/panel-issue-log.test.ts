// リポジトリの画面のイシューのログの列（panel/issue-log.js）の、一覧（list_work）がないときの文。
import { expect, test } from "bun:test";

// common.js は読み込むときに window を見る。ページの値を置いてから読む
const w = globalThis as { window?: unknown };
const had = "window" in w;
if (!had) w.window = { matchMedia: () => ({ matches: false }) };
const { useStore } = await import("../panel/common.js");
const { createIssueLog } = await import("../panel/issue-log.js");
if (!had) delete w.window;

/** 描いた列の中の字（lit-html の値を順につなぐ）。 */
const textOf = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(textOf).join(" ");
  if (v && typeof v === "object" && "values" in v) return textOf((v as { values: unknown[] }).values);
  return typeof v === "string" ? v : "";
};
const pane = (state: Record<string, unknown>) => {
  useStore({ state: { repoView: "issues", cols: 4, repoIssue: 5, issueLog: null, work: null, workError: null, ...state }, set: () => {} });
  return textOf(createIssueLog({ twoColumns: () => false, paneMenu: () => "" }).issueLogPane());
};

test("一覧を読めなかったら、読み込み中のままにせず、読めなかったと出す", () => {
  expect(pane({})).toContain("読み込み中…");
  expect(pane({ workError: { message: "届きません" } })).toContain("読み込めませんでした。");
});

test("番号を選んでいなければ、列を出さない", () => {
  expect(pane({ repoIssue: null })).toBe("");
});
