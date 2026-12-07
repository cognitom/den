// 詳細のタイムラインの並べ方（panel/zoom.js）。DOM なしで試す。
import { expect, test } from "bun:test";
import { ownPairs } from "../panel/pair.js";
import { ZOOM_OPEN, branchLabel, dayLabel, daysAgo, isNotice, mergeZoom, partColors, readAt, talkStatus, trimZoom, webTitle, zoomBuild, zoomQueries, zoomTarget } from "../panel/zoom.js";

const MIN = 60_000;
const NOW = new Date(2026, 10, 10, 12, 0).getTime();
const ev = (seq: number, at: number, extra: Record<string, unknown> = {}) => ({ seq, at, kind: "den", text: `出来事 ${seq}`, tags: ["den"], ...extra });
/** タイムラインに並ぶ記録の seq（上から）。 */
const shown = (events: Record<string, unknown>[]) =>
  zoomBuild(events, NOW)
    .items.filter((it) => it.kind === "ev")
    .map((it) => (it.e as { seq: number }).seq);

test("mergeZoom は seq ごとに 1 つにして seq の順に並べ、使えない記録を捨てる", () => {
  const got = mergeZoom([ev(5, 1), ev(3, 1)], [ev(4, 1), ev(5, 2), { seq: "x" }]);
  expect(got.map((e: { seq: number }) => e.seq)).toEqual([3, 4, 5]);
  expect(got[2].at).toBe(2);
});

test("trimZoom は読み足した側と反対の端から外す", () => {
  const list = [1, 2, 3, 4, 5].map((n) => ev(n, n));
  expect(trimZoom(list, "old", 3).events.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3]);
  expect(trimZoom(list, "new", 3).events.map((e: { seq: number }) => e.seq)).toEqual([3, 4, 5]);
  expect(trimZoom(list, "new", 3).cut).toBe(true);
  expect(trimZoom(list, "new", 9)).toEqual({ events: list, cut: false });
});

test("自分のマージと 10 分以内の「マージされた」が並べば pr を外し、後から届く通知を外す", () => {
  const url = "https://github.com/example/den/pull/200";
  expect(
    shown([
      ev(1, NOW, { kind: "github", text: "PR #200 をマージ", url }),
      ev(2, NOW + 5 * MIN, { kind: "pr", text: "PR #200 がマージされた", url: url.toUpperCase() }),
      ev(3, NOW + 20 * MIN, { kind: "pr", text: "PR #201 がマージされた", url: `${url}1` }),
      ev(4, NOW + 30 * MIN, { kind: "talk", text: "#143 の担当にメッセージ（届かず）", direction: "sent" }),
      ev(5, NOW + 31 * MIN, { kind: "talk", text: "#143 の担当にメッセージ", direction: "sent", msg_hash: "h", body: "本文" }),
    ]),
  ).toEqual([1, 3, 5]);
  // 11 分離れていれば両方出す
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 をマージ", url }), ev(2, NOW + 11 * MIN, { kind: "pr", text: "PR #200 がマージされた", url })])).toEqual([1, 2]);
});

test("日をまたぐところに日付の区切りを、ブランチが変わったところにバーを挟み、そのすぐ下の項目に線を引かない", () => {
  const { items } = zoomBuild(
    [
      ev(1, NOW - 26 * 60 * MIN, { branch: "main" }),
      ev(2, NOW - 25 * 60 * MIN),
      ev(3, NOW - 60 * MIN, { branch: "main" }),
      ev(4, NOW - 50 * MIN, { branch: "fix/1" }),
      ev(5, NOW - 40 * MIN, { branch: "HEAD" }),
    ],
    NOW,
  );
  expect(items.map((it) => `${it.key}${it.kind === "ev" ? (it.line ? "|" : "") : ""}`)).toEqual(["d1", "e1", "e2|", "d3", "e3", "b4", "e4", "b5", "e5"]);
  expect(items.filter((it) => it.kind === "day").map((it) => it.label)).toEqual(["昨日", "今日"]);
  expect(items.filter((it) => it.kind === "branch").map((it) => branchLabel(String(it.branch)))).toEqual(["fix/1 に切り替え", "detached HEAD に切り替え"]);
});

test("ブランチを持たない会話は飛ばしてブランチを比べ、バーは続いた会話の前（前の記録との境）に置く", () => {
  const talkMsg = (seq: number, at: number) => ({ seq, at, kind: "talk", scope: "den", text: "メッセージ", tags: ["talk"], from_persona: "a", to_persona: "b", body: `本文 ${seq}` });
  const fact = (seq: number, at: number, message: number, branch: string) => ({ ...ev(seq, at, { branch }), kind: "talk", tags: ["talk"], direction: "sent", message });
  const { items } = zoomBuild(
    [
      ev(1, NOW - 60 * MIN, { branch: "main" }),
      talkMsg(2, NOW - 50 * MIN),
      fact(3, NOW - 50 * MIN, 2, "fix/1"),
      talkMsg(4, NOW - 45 * MIN),
      ev(5, NOW - 40 * MIN, { branch: "fix/1" }),
      ev(6, NOW - 30 * MIN),
      talkMsg(7, NOW - 20 * MIN),
      ev(8, NOW - 10 * MIN, { branch: "HEAD" }),
    ],
    NOW,
  );
  // 事実の記録は並べない。バーの下の会話には線を引かず、バーの後の記録には線を引く
  expect(items.map((it) => `${it.key}${it.kind === "ev" ? (it.line ? "|" : "") : ""}`)).toEqual(["d1", "e1", "b5", "e2", "e4|", "e5|", "e6|", "b8", "e7", "e8|"]);
});

test("日付の区切りは一番上の項目の前と、それまでで一番新しい日付より先へ進んだ所に入れる（後から取り込んだ前の日では戻さない）", () => {
  const { items } = zoomBuild([ev(1, NOW - 26 * 60 * MIN), ev(2, NOW - 60 * MIN), ev(3, NOW - 25 * 60 * MIN), ev(4, NOW)], NOW);
  expect(items.map((it) => it.key)).toEqual(["d1", "e1", "d2", "e2", "e3", "e4"]);
  // 上へ読み足したら、一番上の区切りは新しい一番上へ移る
  expect(zoomBuild([ev(0, NOW - 26 * 60 * MIN), ev(1, NOW - 26 * 60 * MIN)], NOW).items.map((it) => it.key)).toEqual(["d0", "e0", "e1"]);
  expect(daysAgo(NOW - 26 * 60 * MIN, NOW)).toBe(1);
  expect(daysAgo(NOW, NOW)).toBe(0);
});

test("同じ呼び出しの同じコマンドから続けてできたコマンドのルールの記録は 1 つの項目にまとめ、zoomTarget はまとめた記録のどれでも当たる", () => {
  const command = "docker logout x; docker pull y";
  const call = (seq: number, extra: Record<string, unknown> = {}) => ev(seq, NOW, { kind: "command", tool: "Bash", command, tool_use_id: "t1", ...extra });
  const build = zoomBuild([ev(1, NOW - MIN), call(2), call(3, { kind: "github" }), call(4), ev(5, NOW + MIN), call(6), call(7, { tool_use_id: "t2" }), call(8, { tool_use_id: "t2", command: "other" }), call(9, { tool_use_id: "t2", agent: "a1" })], NOW);
  const evs = build.items.filter((it) => it.kind === "ev");
  // 間に別の記録があれば、同じ呼び出しでもまとめない。呼び出し・コマンド・サブエージェントが違えばまとめない
  expect(evs.map((it) => (it.group ?? [it.e]).map((e) => (e as { seq: number }).seq))).toEqual([[1], [2, 3, 4], [5], [6], [7], [8], [9]]);
  expect(evs[1]!.key).toBe("e2");
  expect(zoomTarget(build, 3)).toBe(3);
  // 止められた操作と会話はまとめない
  const blocked = (seq: number) => ev(seq, NOW, { kind: "blocked", tool: "Bash", command, tool_use_id: "t3" });
  expect(shown([blocked(1), blocked(2)])).toEqual([1, 2]);
});

test("partColors は範囲の分かる記録に、並びの順に青・緑・オレンジ・紫を当て、5 つ目からは青に戻る。同じ範囲は同じ色、重なる範囲と読めない範囲には付けない", () => {
  const command = "a; b; c; d; e; f";
  const at = (seq: number, from: unknown, to: unknown) => ({ seq, command, part_from: from, part_to: to });
  const got = partColors([at(1, 0, 1), at(2, 3, 4), at(3, 6, 7), at(4, 9, 10), at(5, 12, 13), at(6, 12, 13), at(7, null, null), at(8, 15, 99)]);
  expect(got.spans).toEqual([{ from: 0, to: 1, color: 0 }, { from: 3, to: 4, color: 1 }, { from: 6, to: 7, color: 2 }, { from: 9, to: 10, color: 3 }, { from: 12, to: 13, color: 0 }]);
  expect([...got.colors]).toEqual([[1, 0], [2, 1], [3, 2], [4, 3], [5, 0], [6, 0]]);
  // 前の範囲と重なる範囲（置き換えの中のコマンド）は外し、その記録の見出しにも色を付けない
  const nested = partColors([{ seq: 1, command: "ls $(pwd)", part_from: 0, part_to: 9 }, { seq: 2, command: "ls $(pwd)", part_from: 5, part_to: 8 }]);
  expect(nested.spans).toEqual([{ from: 0, to: 9, color: 0 }]);
  expect([...nested.colors]).toEqual([[1, 0]]);
  // 色は外した後に当てる。1 つ目の記録の範囲を外しても、残った範囲は青から始まる
  const inner = "ls $(pwd); cd x";
  const dropped = partColors([
    { seq: 1, command: inner, part_from: 5, part_to: 8 },
    { seq: 2, command: inner, part_from: 0, part_to: 9 },
    { seq: 3, command: inner, part_from: 11, part_to: 15 },
  ]);
  expect(dropped.spans).toEqual([{ from: 0, to: 9, color: 0 }, { from: 11, to: 15, color: 1 }]);
  expect([...dropped.colors]).toEqual([[2, 0], [3, 1]]);
});

test("dayLabel は今日・昨日・今年・それより前で書き分ける", () => {
  expect(dayLabel(NOW - 60 * MIN, NOW)).toBe("今日");
  expect(dayLabel(NOW - 24 * 60 * MIN, NOW)).toBe("昨日");
  expect(dayLabel(new Date(2026, 10, 8, 9).getTime(), NOW)).toBe("11 月 8 日");
  expect(dayLabel(new Date(2025, 0, 3, 9).getTime(), NOW)).toBe("2025 年 1 月 3 日");
});

test("zoomBuild は記録を時刻の順に並べ、zoomTarget は押した記録、外した pr なら自分のマージ、手元になければ null", () => {
  // den が知った順（seq の順）に並べる。時刻が前後しても並べ替えない（取り込んだ「マージされた」は at がマージした時刻）
  expect(shown([ev(3, NOW + 2), ev(1, NOW), ev(2, NOW - 5 * MIN)])).toEqual([1, 2, 3]);
  const url = "https://github.com/example/den/pull/200";
  const build = zoomBuild([ev(10, NOW), ev(20, NOW + 1), ev(30, NOW + 2, { kind: "github", text: "PR #200 をマージ", url }), ev(31, NOW + 3, { kind: "pr", text: "PR #200 がマージされた", url })], NOW);
  expect(zoomTarget(build, 20)).toBe(20);
  expect(zoomTarget(build, 31)).toBe(30);
  expect(zoomTarget(build, 33)).toBeNull();
});

test("自分の操作と対にするのは「をマージ」と「がマージされた」、「を閉じた」と「が閉じられた」だけ", () => {
  const url = "https://github.com/example/den/pull/200";
  // 「PR #n を作成」の後にほかの誰かがマージ・クローズしたら、両方出す
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 を作成", url }), ev(2, NOW + MIN, { kind: "pr", text: "PR #200 がマージされた", url })])).toEqual([1, 2]);
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 をマージ", url }), ev(2, NOW + MIN, { kind: "pr", text: "PR #200 が閉じられた", url })])).toEqual([1, 2]);
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 を閉じた", url }), ev(2, NOW + MIN, { kind: "pr", text: "PR #200 がマージされた", url })])).toEqual([1, 2]);
  // 失敗した操作とは対にしない
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 をマージ", url, failed: 1 }), ev(2, NOW + MIN, { kind: "pr", text: "PR #200 がマージされた", url })])).toEqual([1, 2]);
  expect(shown([ev(1, NOW, { kind: "github", text: "PR #200 を閉じた", url, failed: 1 }), ev(2, NOW + MIN, { kind: "pr", text: "PR #200 が閉じられた", url })])).toEqual([1, 2]);
});

test("閉じの組もマージの組も、どちらが先に記録されていても自分の操作だけを出し、別の PR とは組にしない", () => {
  const url = "https://github.com/example/den/pull/437";
  for (const [own, seen] of [["PR #437 を閉じた", "PR #437 が閉じられた"], ["PR #437 をマージ", "PR #437 がマージされた"]] as const) {
    // 自分の操作が先
    expect(shown([ev(1, NOW, { kind: "github", text: own, url }), ev(2, NOW + MIN, { kind: "pr", text: seen, url })])).toEqual([1]);
    // 見回りが先（seq も時刻も前）
    const build = zoomBuild([ev(1, NOW, { kind: "pr", text: seen, url: url.toUpperCase() }), ev(2, NOW + MIN, { kind: "github", text: own, url })], NOW);
    expect(build.items.filter((it) => it.kind === "ev").map((it) => (it.e as { seq: number }).seq)).toEqual([2]);
    expect(zoomTarget(build, 1)).toBe(2);
    // 別の PR とは組にしない
    expect(shown([ev(1, NOW, { kind: "github", text: own, url }), ev(2, NOW + MIN, { kind: "pr", text: seen.replace("437", "438"), url: url.replace("437", "438") })])).toEqual([1, 2]);
    // 10 分を超えたら組にしない
    expect(shown([ev(1, NOW, { kind: "pr", text: seen, url }), ev(2, NOW + 11 * MIN, { kind: "github", text: own, url })])).toEqual([1, 2]);
  }
});

test("組の候補が複数あれば、時刻の差が一番小さい自分の操作と組にする", () => {
  const url = "https://github.com/example/den/pull/437";
  // 閉じる → 開き直す → 閉じるを 10 分以内にした後で、見回りが閉じたのを見つけた
  const events = [
    ev(1, NOW, { kind: "github", text: "PR #437 を閉じた", url }),
    ev(2, NOW + MIN, { kind: "github", text: "PR #437 を開き直した", url }),
    ev(3, NOW + 4 * MIN, { kind: "github", text: "PR #437 を閉じた", url }),
    ev(4, NOW + 4 * MIN + 10_000, { kind: "pr", text: "PR #437 が閉じられた", url }),
  ];
  expect(ownPairs(events)).toEqual(new Map([[4, 3]]));
  expect(zoomTarget(zoomBuild(events, NOW), 4)).toBe(3);
  // 見回りが先でも、近い方と組にする
  expect(ownPairs([ev(1, NOW, { kind: "pr", text: "PR #437 が閉じられた", url }), ev(2, NOW + 5 * MIN, { kind: "github", text: "PR #437 を閉じた", url }), ev(3, NOW + MIN, { kind: "github", text: "PR #437 を閉じた", url })])).toEqual(new Map([[1, 3]]));
});

test("メッセージを指す事実の記録と、指すメッセージのない後から届く通知は項目にせず、事実の記録からメッセージの届き方を決める", () => {
  const message = (seq: number, at: number) => ev(seq, at, { kind: "talk", text: "メッセージ", scope: "den", from_persona: "a", to_persona: "dotfiles", body: "本文" });
  const fact = (seq: number, at: number, of: number, extra: Record<string, unknown> = {}) => ev(seq, at, { kind: "talk", text: "🔧 dotfiles にメッセージ", direction: "sent", peer: "dotfiles", message: of, ...extra });
  const notice = (seq: number, at: number, extra: Record<string, unknown> = {}) => ev(seq, at, { kind: "talk", text: "🔧 dotfiles にメッセージ（届かず）", direction: "sent", peer: "dotfiles", ...extra });
  expect(isNotice(notice(2, NOW))).toBe(true);
  // 移した記録（direction のない talk）、送った結果の「届かず」（tool_use_id あり）、メッセージを指す通知は、後から届く通知として外さない
  expect(isNotice(ev(3, NOW, { kind: "talk", text: "🔧 dotfiles にメッセージ（届かず）" }))).toBe(false);
  expect(isNotice(notice(4, NOW, { tool_use_id: "t4" }))).toBe(false);
  expect(isNotice(notice(4, NOW, { message: 1 }))).toBe(false);
  const events = [message(1, NOW), fact(2, NOW, 1), message(3, NOW + MIN), fact(4, NOW + MIN, 3), fact(5, NOW + 5 * MIN, 3, { text: "🔧 dotfiles にメッセージ（届かず）" }), notice(6, NOW + 6 * MIN)];
  expect(shown(events)).toEqual([1, 3]);
  expect([...zoomBuild(events, NOW).notices]).toEqual([[3, "undelivered"]]);
});

test("webTitle は文の結びを外す", () => {
  expect(webTitle("docs.anthropic.com/en/docs/claude-code/hooks を開いた")).toBe("docs.anthropic.com/en/docs/claude-code/hooks");
  expect(webTitle("「git-bug …」を検索")).toBe("「git-bug …」");
  expect(webTitle("issue #1 を作成")).toBe("issue #1 を作成");
  // 失敗のマークは後ろに残す
  expect(webTitle("example.com/missing を開いた（失敗）")).toBe("example.com/missing（失敗）");
  expect(webTitle("「x」を検索（失敗）")).toBe("「x」（失敗）");
});

test("talkStatus は事実の記録から決めた届き方、なければ見出しの結びで届き方を決める", () => {
  expect(talkStatus(ev(1, 0, { text: "メッセージ" }), "undelivered")).toBe("undelivered");
  expect(talkStatus(ev(1, 0, { text: "メッセージ" }), "delivered")).toBe("delivered");
  expect(talkStatus(ev(1, 0, { text: "x にメッセージ（届かず）" }))).toBe("undelivered");
  expect(talkStatus(ev(1, 0, { text: "x にメッセージ（断られた）" }), null)).toBe("refused");
  expect(talkStatus(ev(1, 0, { text: "x にメッセージ" }), null)).toBeNull();
});

test("readAt はアドレスの at を記録の seq として読む。数でない値と大きすぎる値は null", () => {
  expect(readAt("12")).toBe(12);
  expect(readAt(null)).toBeNull();
  for (const raw of ["", "-1", "1.5", "1e3", "x", "99999999999999999999"]) expect(readAt(raw)).toBeNull();
});

test("zoomQueries は、中心の前（中心を含む）と後を ZOOM_OPEN 件ずつ、一番新しい記録を 1 件読む引数", () => {
  expect(zoomQueries.around(7)).toEqual([{ before: 8, limit: ZOOM_OPEN }, { after: 7, oldest_first: true, limit: ZOOM_OPEN }]);
  expect(zoomQueries.latest()).toEqual({ limit: 1 });
});
