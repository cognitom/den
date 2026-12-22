// 新しいコンソールのレポートの画面の、返事の読み方と並べ方と md の段（console/report-model.ts）、アドレス（console/address.ts）。
import { expect, test } from "bun:test";
import { reportOf, reportUrl } from "../console/address.ts";
import { readFailed } from "../console/report-data.ts";
import { dayLabel, dayRows, infoOf, inline, joinPages, listItems, monthLabel, parseMd, readPage, recentDay, shownPick } from "../console/report-model.ts";

const page = readPage({
  today: "2026-12-20",
  months: ["2026-12", "2026-11", 3],
  more: true,
  days: [
    { day: "2026-12-20", daily: null, flashes: [{ name: "2026-12-20-01.md", start: "0:00", end: "11:20" }] },
    {
      day: "2026-12-19",
      daily: { name: "2026-12-19-daily.md", summary: "要約", concerns: 2 },
      flashes: [{ name: "2026-12-19-02.md", start: "10:10", end: "14:30" }, { name: "2026-12-19-01.md", start: "0:00", end: "10:10" }, { bad: 1 }],
      reporters: [{ name: "2026-12-19-disk-usage-0930.md", reporter: "disk-usage", at: "9:30", concerns: 1 }],
      meetings: [{ name: "2026-12-19-1530-meeting.md", small: true, at: "15:30", summary: "項目を直した" }, { bad: 1 }],
    },
    { day: "2026-11-30", daily: { name: "2026-11-30-daily.md" }, flashes: [] },
    { nope: true },
  ],
});

test("返事を読む: 形の違うものは捨てる", () => {
  expect(page.days.map((d) => d.day)).toEqual(["2026-12-20", "2026-12-19", "2026-11-30"]);
  expect(page.months).toEqual(["2026-12", "2026-11"]);
  expect(page.days[1]!.flashes).toHaveLength(2);
  expect(page.days[1]!.meetings.map((m) => m.name)).toEqual(["2026-12-19-1530-meeting.md"]);
  expect(page.days[0]!.meetings).toEqual([]);
  expect(readPage(null)).toEqual({ today: null, months: [], days: [], more: false });
});

test("読み足したページをつなぎ、今日と続きは後のページのもの", () => {
  const older = { ...page, days: [page.days[2]!], more: false };
  const joined = joinPages([{ ...page, days: page.days.slice(0, 2) }, older])!;
  expect(joined.days.map((d) => d.day)).toEqual(["2026-12-20", "2026-12-19", "2026-11-30"]);
  expect(joined.more).toBe(false);
  expect(joinPages([])).toBeNull();
});

test("日付と月の字。今日と年が違えば年を付ける", () => {
  expect(dayLabel("2026-12-19", "2026-12-20")).toBe("12月19日（土）");
  expect(dayLabel("2025-12-31", "2026-01-01")).toBe("2025年12月31日（水）");
  expect(monthLabel("2026-11", "2026-12-20")).toBe("11月");
  expect(monthLabel("2026-11", null)).toBe("2026年11月");
  expect([0, 1, 2, 3].map((n) => recentDay(`2026-12-${20 - n}`, "2026-12-20"))).toEqual([true, true, true, false]);
});

test("速報の行は時刻の順に混ぜ、カスタムのレポーターは名前と時刻", () => {
  expect(dayRows(page.days[1]!).map((r) => `${r.kind} ${r.when}`)).toEqual(["速報 0:00〜10:10", "disk-usage 9:30", "速報 10:10〜14:30"]);
});

test("月が替わるところに月の見出し。絞り込んだら出さない", () => {
  expect(listItems(page, false).map((i) => i.key)).toEqual(["2026-12-20", "2026-12-19", "m:2026-11", "2026-11-30"]);
  expect(listItems(page, true).map((i) => i.key)).toEqual(["2026-12-20", "2026-12-19", "2026-11-30"]);
});

test("出す中身: 選んだもの、列を並べる幅では一番新しい日次のまとめ、1 列では選んだものだけ", () => {
  expect(shownPick(page, "x.md", true)).toBe("x.md");
  expect(shownPick(page, null, false)).toBe("2026-12-19-daily.md");
  expect(shownPick(page, null, true)).toBeNull();
  expect(shownPick({ ...page, days: [page.days[0]!] }, null, false)).toBe("2026-12-20-01.md");
  expect(shownPick({ ...page, days: [{ ...page.days[1]!, daily: null }] }, null, false)).toBe("2026-12-19-1530-meeting.md");
});

test("レポートの日と種類。一覧になければファイルの名前から読む", () => {
  expect(infoOf(page, "2026-12-19-01.md")).toEqual({ day: "2026-12-19", kind: "速報", when: "0:00〜10:10" });
  expect(infoOf(page, "2026-12-19-disk-usage-0930.md")).toEqual({ day: "2026-12-19", kind: "速報", when: "disk-usage 9:30" });
  expect(infoOf(page, "2026-12-19-1530-meeting.md")).toEqual({ day: "2026-12-19", kind: "小さな会議", when: "15:30" });
  expect(infoOf(null, "2026-10-01-daily.md")).toEqual({ day: "2026-10-01", kind: "日次", when: null });
  expect(infoOf(null, "2026-10-01-disk-usage-0905.md")).toEqual({ day: "2026-10-01", kind: "速報", when: "disk-usage 9:05" });
  expect(infoOf(null, "2026-10-01-0905-meeting-2.md")).toEqual({ day: "2026-10-01", kind: "会議", when: "9:05" });
  // 一覧にない会議の記録は、読んだ中身の small でバッジを決める
  expect(infoOf(null, "2026-10-01-0905-meeting.md", true)).toEqual({ day: "2026-10-01", kind: "小さな会議", when: "9:05" });
  expect(infoOf(null, "memo.md")).toBeNull();
});

test("md の段: 一番上の # は出さず、箇条書きの字下げと続きの行、引用、コード", () => {
  const md = "# 日次のまとめ\n\n本文の\n1 行目\n\n## 気にすべき点\n\n- **太字**: `code`\n  続き\n  - 深い\n1. 番号\n\n> 引用\n\n```\na\n# b\n```\n### 小見出し";
  expect(parseMd(md)).toEqual([
    { kind: "p", text: "本文の 1 行目" },
    { kind: "h2", text: "気にすべき点" },
    { kind: "ul", items: [{ text: "**太字**: `code` 続き", deep: false }, { text: "深い", deep: true }] },
    { kind: "ol", items: [{ text: "番号", deep: false }] },
    { kind: "quote", text: "引用" },
    { kind: "pre", text: "a\n# b" },
    { kind: "h3", text: "小見出し" },
  ]);
  // 閉じの # は空白を挟んだものだけを外す
  expect(parseMd("## 対応言語: C#\n### 見出し ##")).toEqual([{ kind: "h2", text: "対応言語: C#" }, { kind: "h3", text: "見出し" }]);
  expect(inline("**太字**: `code` と <b>")).toEqual([{ kind: "b", text: "太字" }, { kind: "text", text: ": " }, { kind: "code", text: "code" }, { kind: "text", text: " と <b>" }]);
});

test("アドレス: 開いたレポートを report= に載せ、ファイルの名前でないものは読まない", () => {
  expect(reportUrl(null, "2026-12-19-daily.md")).toBe("/?view=report&report=2026-12-19-daily.md");
  expect(reportUrl("den", null)).toBe("/r/den?view=report");
  expect(reportOf("?view=report&report=2026-12-19-daily.md")).toBe("2026-12-19-daily.md");
  expect(reportOf("?view=report&report=../x.md")).toBeNull();
  expect(reportOf("?view=report")).toBeNull();
});

test("読めなかった理由は、den の答えの error か失敗の code が unavailable ならレポートを持たない den の文、ほかは失敗の message", () => {
  expect(readFailed({ code: "tool_error", message: "x", result: { error: "unavailable" } })).toBe("この den はレポートを持っていません");
  expect(readFailed({ code: "unavailable", message: "x" })).toBe("この den はレポートを持っていません");
  expect(readFailed({ code: "needs_reauth", message: "x" })).toBe("ログインが切れました。ログインし直してください");
  expect(readFailed({ code: "tool_error", message: "壊れた" })).toBe("壊れた");
  expect(readFailed(new TypeError("Failed to fetch"))).toBe("Failed to fetch");
  expect(readFailed(null)).toBe("読み込みに失敗しました");
});
