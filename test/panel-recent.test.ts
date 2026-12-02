// 人格のメニューの「近日の記録」の項目（panel/recent.js）。
import { expect, test } from "bun:test";

// panel/recent.js は common.js を読み、common.js は読み込むときに window を見る。ページの値を置いてから読む
const w = globalThis as { window?: unknown };
const had = "window" in w;
if (!had) w.window = { matchMedia: () => ({ matches: false }) };
const { RECENT_SHOWN, recentItems } = await import("../panel/recent.js");
if (!had) delete w.window;

const NOW = new Date(2026, 10, 17, 12, 0).getTime();
const at = (month: number, day: number, h = 10, m = 0) => new Date(2026, month - 1, day, h, m).getTime();
const rec = (id: string, started: number | null, ended: number | null, url: string | null = `https://claude.ai/code/session_${id}`) => ({ session_id: id, url, started_at: started, ended_at: ended });

test("今日・昨日・一昨日、それより前は年月日。同じ日が 2 つ以上あれば、その日の分だけ時刻を付ける", () => {
  const items = recentItems(
    [rec("a", at(11, 17, 9, 10), at(11, 17, 11)), rec("b", at(11, 17, 0, 40), at(11, 17, 9)), rec("c", at(11, 16, 15), at(11, 17)), rec("d", at(11, 15), null), rec("e", at(11, 14), at(11, 15)), rec("f", at(1, 5), at(1, 6))],
    NOW,
  );
  expect(items.map((i) => i.name)).toEqual(["今日 09:10", "今日 00:40", "昨日", "一昨日", "2026/11/14", "2026/01/05"]);
  expect(items[0]?.url).toBe("https://claude.ai/code/session_a");
});

test("並べるのは den の順のまま 6 件まで。並べない記録は、時刻を付けるかに数えない", () => {
  const rows = Array.from({ length: 8 }, (_, i) => rec(`s${i}`, at(11, 10 - i), at(11, 11 - i)));
  rows[7] = rec("s7", at(11, 10, 8), at(11, 10, 9)); // 7 件目以降に同じ日がいても、6 件の中では 1 つだけ
  const items = recentItems(rows, NOW);
  expect(items).toHaveLength(RECENT_SHOWN);
  expect(items[0]?.name).toBe("2026/11/10");
});

test("始まりが分からなければ替えた時刻で名前を作り、どちらも分からない記録は出さない。URL がなければ null", () => {
  const items = recentItems([rec("now", at(11, 17, 8), null, null), rec("x", null, at(11, 16, 20)), rec("y", null, null), rec("z", at(11, 16, 1), at(11, 16, 2), "javascript:alert(1)")], NOW);
  expect(items.map((i) => [i.name, i.url])).toEqual([
    ["今日", null],
    ["昨日 20:00", "https://claude.ai/code/session_x"],
    ["昨日 01:00", null],
  ]);
});

test("sessions がない・形が違うときは空", () => {
  expect(recentItems(undefined, NOW)).toEqual([]);
  expect(recentItems([null, 1, "x"], NOW)).toEqual([]);
});
