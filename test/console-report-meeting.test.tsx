// レポートの画面の会議の記録（#1046。console/ReportView.tsx）の DOM と、直に開いたときの見出しのバッジを、ヘッドレス DOM で確かめる。
// 場面は撮影と同じ normalScene と、shots-report.mjs のレポートのツールの代用品（fakeReport）。見た目は撮影（shots-panel2-report.mjs）が撮る。
import { $, openConsole, until, useConsoleDom } from "./console-dom.tsx";
import { expect, test } from "bun:test";
import { normalScene } from "./panel/scenes.mjs";
import { fakeReport } from "./panel/shots-report.mjs";

useConsoleDom();

const DAY = "#rpList [data-testid=report-day]";
const MEETING_ROW = "[data-rp-pick$='-meeting.md']";
const FOLDED = "button[aria-expanded=false]";

test("前の日の会議の記録は、速報を畳んだ日でも並べる", async () => {
  await openConsole({ path: "/r/den?view=report", scene: normalScene, width: 444, height: 858, fakes: [fakeReport] });
  await until(() => document.querySelectorAll(DAY).length > 4, "一覧が出ない");
  const day = [...document.querySelectorAll(DAY)].find((d) => d.querySelector(MEETING_ROW) && d.querySelector(FOLDED));
  expect(day).toBeDefined();
  expect(day!.querySelector(MEETING_ROW)!.textContent).toContain("小さな会議");
});

test("一覧に読んでいない日の小さな会議の記録を直に開くと、見出しのバッジは「小さな会議」", async () => {
  // 一番古い日（1 回目の一覧には入らない）に、小さな会議の記録を足す
  const older = () => {
    const days = (window as unknown as { __rpDays: Array<{ day: string; meetings: object[] }> }).__rpDays;
    const last = days.at(-1)!;
    last.meetings.push({ name: `${last.day}-0800-meeting.md`, small: true, at: "8:00", summary: "古い小さな会議" });
  };
  // 代用品の一番古い日は、40 日前
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 40);
  const pad = (n: number) => String(n).padStart(2, "0");
  const name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-0800-meeting.md`;
  await openConsole({ path: `/r/den?view=report&report=${name}`, scene: normalScene, fakes: [fakeReport, older] });
  await until(() => document.querySelector("#rpDoc article"), "中身が出ない");
  expect(document.querySelector(`#rpList [data-rp-pick="${name}"]`)).toBeNull();
  await until(() => $("[data-testid=report-doc-head]").textContent?.includes("小さな会議"), "見出しのバッジが「小さな会議」にならない");
});
