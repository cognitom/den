// コンソールの「レポート」の画面（#1054）が読む、設定の reports/ の速報と日次のまとめの棚を確かめる。
import { expect, test } from "bun:test";
import { mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concernCount, ReportShelf, summaryLine } from "../src/report/report-shelf.ts";

const flash = (day: string, from: string, to: string, concerns: string[] = [], quiet = false) =>
  `---\nkind: flash\nday: ${day}\nfrom: 1\nto: 2\n${quiet ? "quiet: true\n" : ""}---\n\n# 速報 ${day} ${from}〜${to}\n\n要約。\n\n## 気にすべき点\n\n${concerns.length ? concerns.map((c) => `- ${c}`).join("\n") : "なし"}\n\n## リポジトリ\n\n- 動き\n`;
const daily = (day: string, summary: string, concerns: string[]) =>
  `---\nkind: daily\nday: ${day}\n---\n\n# 日次のまとめ ${day}\n\n${summary}\n2 行目。\n\n## 気にすべき点\n\n${concerns.map((c) => `- ${c}`).join("\n")}\n  - 字下げした項目は数えない\n\n## 速報をまたいだ気づき\n\n- 別の節\n`;

/** 2026-12-04 16:00（den の手元の時刻）。 */
const NOW = new Date(2026, 11, 4, 16, 0).getTime();

async function shelfWith(files: Record<string, string>): Promise<ReportShelf> {
  const dir = await mkdtemp(join(tmpdir(), "den-reports-"));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return new ReportShelf(dir);
}

test("気にすべき点の数は、その節の字下げしていない項目の数。「なし」は数えない。要約は見出しの後の 1 行目", () => {
  expect(concernCount("# 速報\n\n要約\n\n## 気にすべき点\n\n- a\n- b\n  - c\n\n## リポジトリ\n\n- d\n")).toBe(2);
  expect(concernCount("## 気にすべき点\n\n- なし\n")).toBe(0);
  expect(concernCount("## 気にすべき点\n\n- なし（材料は見回りの記録だけ）\n")).toBe(0);
  expect(concernCount("## 気にすべき点\n\nなし\n")).toBe(0);
  expect(concernCount("# 速報\n\n- a\n")).toBe(0);
  expect(summaryLine("# 日次のまとめ\n\n6 人格が **動き**、`git` を\n2 行目\n")).toBe("6 人格が 動き、git を");
  expect(summaryLine("# 日次のまとめ\n\n## 気にすべき点\n")).toBe("");
  expect(summaryLine("# 日次のまとめ\n\n- 6 人格が動いた\n- 2 行目\n")).toBe("6 人格が動いた");
  expect(summaryLine("# 日次のまとめ\n\n> - **引用** の中\n")).toBe("引用 の中");
  expect(summaryLine("# 日次のまとめ\n\n1. 番号つき\n")).toBe("番号つき");
});

test("日ごとに新しい日から返す。速報の範囲は前の速報の終わりから続き、前の日の最後の速報は 24:00 まで。quiet の速報は返さず、quiet しかない日は日ごと返さない", async () => {
  const shelf = await shelfWith({
    "2026-12-04-01.md": flash("2026-12-04", "00:12", "11:20"),
    "2026-12-04-02.md": flash("2026-12-04", "11:25", "15:40", ["den/サブ: x"]),
    "2026-12-03-01.md": flash("2026-12-03", "01:00", "10:10"),
    "2026-12-03-02.md": flash("2026-12-03", "10:15", "22:00", ["a", "b"]),
    "2026-12-03-daily.md": daily("2026-12-03", "6 人格が動いた。", ["a", "b"]),
    "2026-12-02-01.md": flash("2026-12-02", "動きなし", "", [], true),
    "2026-11-30-01.md": flash("2026-11-30", "09:00", "10:00"),
    "2026-11-30-02.md": flash("2026-11-30", "動きなし", "", [], true),
    "2026-11-30-daily.md": daily("2026-11-30", "動きは api の 1 本だけ。", []),
    "memo.md": "ほかのファイル",
  });
  const list = await shelf.list({}, NOW);
  expect(list.today).toBe("2026-12-04");
  expect(list.months).toEqual(["2026-12", "2026-11"]);
  expect(list.more).toBe(false);
  expect(list.days).toEqual([
    {
      day: "2026-12-04",
      daily: null,
      flashes: [
        { name: "2026-12-04-01.md", start: "0:00", end: "11:20", concerns: 0 },
        { name: "2026-12-04-02.md", start: "11:20", end: "15:40", concerns: 1 },
      ],
      reporters: [],
      meetings: [],
    },
    {
      day: "2026-12-03",
      daily: { name: "2026-12-03-daily.md", summary: "6 人格が動いた。", concerns: 2 },
      flashes: [
        { name: "2026-12-03-01.md", start: "0:00", end: "10:10", concerns: 0 },
        { name: "2026-12-03-02.md", start: "10:10", end: "24:00", concerns: 2 },
      ],
      reporters: [],
      meetings: [],
    },
    {
      day: "2026-11-30",
      daily: { name: "2026-11-30-daily.md", summary: "動きは api の 1 本だけ。", concerns: 0 },
      flashes: [{ name: "2026-11-30-01.md", start: "0:00", end: "10:00", concerns: 0 }],
      reporters: [],
      meetings: [],
    },
  ]);
});

test("月と before で絞り、limit 日ずつ返す。続きがあれば more", async () => {
  const shelf = await shelfWith({
    "2026-12-02-01.md": flash("2026-12-02", "00:00", "10:00"),
    "2026-12-01-01.md": flash("2026-12-01", "00:00", "10:00"),
    "2026-11-30-01.md": flash("2026-11-30", "00:00", "10:00"),
  });
  const first = await shelf.list({ limit: 1 }, NOW);
  expect(first.days.map((d) => d.day)).toEqual(["2026-12-02"]);
  expect(first.more).toBe(true);
  const next = await shelf.list({ limit: 1, before: "2026-12-02" }, NOW);
  expect(next.days.map((d) => d.day)).toEqual(["2026-12-01"]);
  expect((await shelf.list({ month: "2026-11" }, NOW)).days.map((d) => d.day)).toEqual(["2026-11-30"]);
  await expect(shelf.list({ month: "2026-1" }, NOW)).rejects.toMatchObject({ code: "invalid" });
  await expect(shelf.list({ limit: 0 }, NOW)).rejects.toMatchObject({ code: "invalid" });
});

test("日次のまとめがなく、最後の速報をその日のうちに書いた前の日は、まだ閉じていない（見出しの終わりまで）。次の日以降に書いていれば 24:00。quiet の速報しかない月は月の一覧に出さない", async () => {
  const shelf = await shelfWith({
    "2026-12-03-01.md": flash("2026-12-03", "01:00", "22:40"),
    "2026-12-01-01.md": flash("2026-12-01", "01:00", "21:10"),
    "2026-10-31-01.md": flash("2026-10-31", "動きなし", "", [], true),
  });
  const same = new Date(2026, 11, 3, 22, 45);
  await utimes(join(shelf.dir, "2026-12-03-01.md"), same, same);
  // 静かな日が続いても、日を閉じた速報を次の日に書いていれば閉じている
  const next = new Date(2026, 11, 2, 0, 5);
  await utimes(join(shelf.dir, "2026-12-01-01.md"), next, next);
  const list = await shelf.list({}, NOW);
  expect(list.days).toEqual([
    { day: "2026-12-03", daily: null, flashes: [{ name: "2026-12-03-01.md", start: "0:00", end: "22:40", concerns: 0 }], reporters: [], meetings: [] },
    { day: "2026-12-01", daily: null, flashes: [{ name: "2026-12-01-01.md", start: "0:00", end: "24:00", concerns: 0 }], reporters: [], meetings: [] },
  ]);
  expect(list.months).toEqual(["2026-12"]);
});

test("カスタムのレポーターの速報は、レポーターの名前と書いた時刻で時刻の順に返す。それだけの日も返し、1 本は種類 reporter で返す", async () => {
  const custom = (name: string, at: string, concerns: string[]) => `---\nkind: reporter\nreporter: ${name}\nat: 2026-12-02 ${at}\n---\n\n# 速報 ${name} 2026-12-02 ${at}\n\n要約。\n\n## 気にすべき点\n\n${concerns.map((c) => `- ${c}`).join("\n")}\n`;
  const shelf = await shelfWith({
    "2026-12-02-disk-1405.md": custom("disk", "14:05", ["/ が 91%", "/home が 80%"]),
    "2026-12-02-load-0930.md": custom("load", "09:30", ["load 12"]),
    "2026-12-02-01.md": flash("2026-12-02", "動きなし", "", [], true),
  });
  const list = await shelf.list({}, NOW);
  expect(list.months).toEqual(["2026-12"]);
  expect(list.days).toEqual([
    {
      day: "2026-12-02",
      daily: null,
      flashes: [],
      reporters: [
        { name: "2026-12-02-load-0930.md", reporter: "load", at: "9:30", concerns: 1 },
        { name: "2026-12-02-disk-1405.md", reporter: "disk", at: "14:05", concerns: 2 },
      ],
      meetings: [],
    },
  ]);
  const one = await shelf.get("2026-12-02-disk-1405.md");
  expect(one).toMatchObject({ name: "2026-12-02-disk-1405.md", kind: "reporter", day: "2026-12-02" });
  expect(one.text.startsWith("# 速報 disk 2026-12-02 14:05")).toBe(true);
});

test("会議の記録は、フロントマターと見出しを付けて終えた時分の名前で置き、同じ分なら連番を付ける。一覧には定期の会議か小さな会議かと時刻と要約を、それだけの日も返す", async () => {
  const shelf = await shelfWith({ "2026-12-02-01.md": flash("2026-12-02", "動きなし", "", [], true) });
  const started = new Date(2026, 11, 2, 9, 0).getTime();
  const finished = new Date(2026, 11, 2, 9, 40).getTime();
  const regular = await shelf.writeMeeting({ small: false, startedAt: started, finishedAt: finished, text: "# 議長の見出し\n\n共有の項目を 1 つ足した。\n\n## 足した項目\n\n- 返事の形（reply-style.md）\n" });
  expect(regular).toBe("2026-12-02-0940-meeting.md");
  const small = await shelf.writeMeeting({ small: true, startedAt: null, finishedAt: finished, text: "---\nkind: x\n---\n項目を 1 つ直した。\n" });
  expect(small).toBe("2026-12-02-0940-meeting-2.md");
  const text = await Bun.file(join(shelf.dir, regular)).text();
  expect(text).toBe("---\nkind: meeting\nmeeting: regular\nstarted: 2026-12-02 09:00\nfinished: 2026-12-02 09:40\n---\n\n# 会議 2026-12-02 09:40\n\n共有の項目を 1 つ足した。\n\n## 足した項目\n\n- 返事の形（reply-style.md）\n");
  const list = await shelf.list({}, NOW);
  expect(list.months).toEqual(["2026-12"]);
  expect(list.days).toEqual([
    {
      day: "2026-12-02",
      daily: null,
      flashes: [],
      reporters: [],
      meetings: [
        { name: regular, small: false, at: "9:40", summary: "共有の項目を 1 つ足した。" },
        { name: small, small: true, at: "9:40", summary: "項目を 1 つ直した。" },
      ],
    },
  ]);
  const one = await shelf.get(small);
  expect(one).toMatchObject({ name: small, kind: "meeting", day: "2026-12-02", small: true });
  expect((await shelf.get(regular)).small).toBe(false);
  expect(one.text).toBe("# 小さな会議 2026-12-02 09:40\n\n項目を 1 つ直した。\n");
});

test("見出しを読めない今日の速報の終わりは、md を書いた時刻", async () => {
  const shelf = await shelfWith({ "2026-12-04-01.md": "---\nkind: flash\nday: 2026-12-04\nfrom: 1\nto: 2\n---\n\n# 速報\n\n要約\n" });
  const at = new Date(2026, 11, 4, 9, 5);
  await utimes(join(shelf.dir, "2026-12-04-01.md"), at, at);
  expect((await shelf.list({}, NOW)).days[0]!.flashes[0]).toMatchObject({ start: "0:00", end: "9:05" });
});

test("1 本はフロントマターを除いて返す。名前の形でなければ invalid、なければ not_found。ディレクトリがなければ一覧は空", async () => {
  const shelf = await shelfWith({ "2026-12-03-daily.md": daily("2026-12-03", "要約。", []) });
  const one = await shelf.get("2026-12-03-daily.md");
  expect(one).toMatchObject({ name: "2026-12-03-daily.md", kind: "daily", day: "2026-12-03" });
  expect(one.text.startsWith("# 日次のまとめ 2026-12-03")).toBe(true);
  await expect(shelf.get("../secret.md")).rejects.toMatchObject({ code: "invalid" });
  await expect(shelf.get("2026-12-01-01.md")).rejects.toMatchObject({ code: "not_found" });
  expect(await new ReportShelf(join(shelf.dir, "none")).list({}, NOW)).toEqual({ today: "2026-12-04", months: [], days: [], more: false });
});
