// コンソールのホームのタイムラインの組み立て（panel/timeline.js）。DOM なしで試す。
import { expect, test } from "bun:test";
import { buildTimeline, homeEvent, isLiaison, isMessageBody, refParts, THREAD_GAP, urlRef } from "../panel/timeline.js";

test("メッセージの記録は、話した側の人格の記録の形に読み替える（den の外からなら受けた形）。ほかの記録はそのまま", () => {
  const message = { seq: 5, at: 1, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", persona: null, repo: null, issues: [], from_persona: "a", to_persona: "b", to_name: "💻 b", body: "本文", status: "delivered" };
  expect(homeEvent(message)).toEqual({ ...message, scope: undefined, persona: "a", direction: "sent", peer: "b", peer_name: "💻 b" } as never);
  const outside = { ...message, from_persona: undefined, from_name: "🦜 連絡係", to_name: undefined };
  expect(homeEvent(outside)).toMatchObject({ persona: "b", direction: "received", peer: null, peer_name: "🦜 連絡係" });
  expect(homeEvent(outside)).not.toHaveProperty("scope");
  const shared = { seq: 6, at: 1, kind: "den", text: "claude の版が変わった", tags: ["claude"], scope: "den" };
  expect(homeEvent(shared)).toBe(shared);
});

test("メッセージ本体の記録（読み替えた全体の talk）だけを、要約の付く記録とする。人格の talk の記録とほかの記録は違う", () => {
  const message = { seq: 5, at: 1, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", persona: null, from_persona: "a", to_persona: "b", body: "本文" };
  expect(isMessageBody(homeEvent(message))).toBe(true);
  expect(isMessageBody(homeEvent({ ...message, from_persona: undefined, from_name: "🦜 連絡係" }))).toBe(true);
  expect(isMessageBody(homeEvent({ ...message, to_persona: undefined, to_name: "💻 外" }))).toBe(true);
  expect(isMessageBody({ seq: 6, at: 1, kind: "talk", text: "💻 b にメッセージ（届かず）", tags: ["talk"], persona: "a", direction: "sent", peer: "b" })).toBe(false);
  expect(isMessageBody({ seq: 7, at: 1, kind: "command", text: "ls", tags: ["shell"], persona: "a", from_persona: "a" })).toBe(false);
});

const MIN = 60_000;
let seq = 0;
const ev = (persona: string, at: number, extra: Record<string, unknown> = {}) => ({ seq: ++seq, at: at * MIN, kind: "command", text: `${persona} の操作`, tags: ["shell"], persona, ...extra });
const talk = (persona: string, at: number, peer: string, extra: Record<string, unknown> = {}) => ev(persona, at, { kind: "talk", tags: ["talk"], direction: "sent", peer, ...extra });
/** 項目の並びを短い形にする。 */
const shape = (items: any[]) =>
  items.map((it) =>
    it.kind === "sep" ? `sep ${it.from ? `←${it.from.peer_name ?? it.from.peer}` : it.persona}` : it.kind === "th" ? `th[${it.items.map((x: any) => `${x.kind} ${x.e.persona}`).join(", ")}]` : `${it.kind} ${it.e.persona}${it.kind === "msg" && !it.to ? " (送り先なし)" : ""}`,
  );

test("新しいものを上に、人格が替わるところに段を置く。段の中も新しい順", () => {
  const items = buildTimeline([ev("a", 1), ev("a", 2), ev("b", 3), talk("a", 4, "c")]);
  expect(shape(items)).toEqual(["sep a", "msg a", "sep b", "ev b", "sep a", "ev a", "ev a"]);
  expect(items[0]).toMatchObject({ kind: "sep", at: 4 * MIN });
  // 送り先は、ぶら下げた返事のない吹き出しに出す
  expect(items[1]!.to).toBe(true);
});

test("リポジトリと全体の記録は、リポジトリごと・全体の段にし、返事の塊に入れない（#698）", () => {
  const shared = (scope: string, repo: string | null, at: number) => ({ seq: ++seq, at: at * MIN, kind: "den", text: `${scope} の出来事`, tags: ["den"], persona: null, scope, repo });
  const items = buildTimeline([talk("a", 1, "b"), shared("repo", "x", 2), shared("repo", "x", 3), shared("repo", "y", 4), shared("den", null, 5), talk("b", 6, "a")]);
  const seps = items.filter((it: any) => it.kind === "sep").map((it: any) => [it.persona, it.shared ? `${it.shared.scope}:${it.shared.repo ?? ""}` : null]);
  // 返事をぶら下げた塊（最後の返事の時刻）が上。リポジトリと全体の記録は塊に入れず、それぞれの段に並ぶ
  expect(seps).toEqual([["a", null], [null, "den:"], [null, "repo:y"], [null, "repo:x"]]);
  expect((items.find((it: any) => it.kind === "th") as any).items.map((x: any) => x.kind)).toEqual(["msg"]);
  expect(items.filter((it: any) => it.kind === "ev")).toHaveLength(4);
});

test("段の鍵は段の一番古い項目のもので、同じ人の項目が上に続けて届いても変わらない（#679）", () => {
  const a1 = ev("a", 1), a2 = ev("a", 2), b3 = ev("b", 3);
  const before = buildTimeline([a1, a2, b3]);
  const after = buildTimeline([a1, a2, b3, ev("b", 4), ev("b", 5)]);
  const seps = (items: any[]) => items.filter((it) => it.kind === "sep").map((it) => it.key);
  expect(seps(before)).toEqual([`s${b3.seq}`, `s${a1.seq}`]);
  expect(seps(after)).toEqual(seps(before));
});

test("同じ人格でも 1 時間あいたら段を分ける", () => {
  expect(shape(buildTimeline([ev("a", 0), ev("a", 61)]))).toEqual(["sep a", "ev a", "sep a", "ev a"]);
});

test("同じ二人のメッセージが 30 分以内に続けば、返事を最初の吹き出しの下にぶら下げ、間の二人の記録も中に入れる。塊は最後の返事の時刻に置く", () => {
  const items = buildTimeline([talk("den", 1, "polar"), ev("polar", 2), ev("other", 3), talk("polar", 4, "den"), talk("den", 5, "polar"), ev("polar", 20)]);
  expect(shape(items)).toEqual(["sep polar", "ev polar", "sep den", "msg den (送り先なし)", "th[ev polar, msg polar, msg den]", "sep other", "ev other"]);
  expect(items.find((it) => it.kind === "sep" && it.persona === "den")!.at).toBe(5 * MIN);
});

test("返事が来なかった間の記録は、塊に入れずに戻す", () => {
  const items = buildTimeline([talk("den", 1, "polar"), ev("polar", 2)]);
  expect(shape(items)).toEqual(["sep polar", "ev polar", "sep den", "msg den"]);
});

test("前のメッセージから 30 分より後の返事はぶら下げない（30 分ちょうどはぶら下げる）", () => {
  const gap = THREAD_GAP / MIN;
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("b", gap + 1, "a")]))).toEqual(["sep b", "msg b", "sep a", "msg a"]);
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("b", gap, "a")]))).toEqual(["sep a", "msg a (送り先なし)", "th[msg b]"]);
  // 30 分は前のメッセージから数える（最初の吹き出しからではない）
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("b", 20, "a"), talk("a", 40, "b")]))).toEqual(["sep a", "msg a (送り先なし)", "th[msg b, msg a]"]);
});

test("間にどちらかがほかの相手と話したら、ぶら下げない", () => {
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("b", 1, "c"), talk("b", 2, "a")]))).toEqual(["sep b", "msg b", "msg b", "sep a", "msg a"]);
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("c", 1, "a"), talk("b", 2, "a")]))).toEqual(["sep b", "msg b", "sep c", "msg c", "sep a", "msg a"]);
  // ほかの二人の会話は切らない
  expect(shape(buildTimeline([talk("a", 0, "b"), talk("c", 1, "d"), talk("b", 2, "a")]))).toEqual(["sep a", "msg a (送り先なし)", "th[msg b]", "sep c", "msg c"]);
});

test("den の外の相手とのメッセージは、相手の名前で二人を見分ける", () => {
  const out = (persona: string, at: number, name: string) => ev(persona, at, { kind: "talk", tags: ["talk"], direction: "received", peer_name: name });
  expect(shape(buildTimeline([out("a", 0, "外の人"), talk("a", 1, "", { peer: undefined, peer_name: "外の人" })]))).toEqual(["sep ←外の人", "msg a (送り先なし)", "th[msg a]"]);
  expect(shape(buildTimeline([out("a", 0, "外の人"), talk("a", 1, "", { peer: undefined, peer_name: "別の人" })]))).toEqual(["sep a", "msg a", "sep ←外の人", "msg a"]);
});

test("受けた側だけの talk は、受けた人格ではなく送り主の段に入れる。送り主が替われば段を分ける", () => {
  const got = (persona: string, at: number, extra: Record<string, unknown>) => ev(persona, at, { kind: "talk", tags: ["talk"], direction: "received", ...extra });
  const items = buildTimeline([ev("a", 0), got("a", 1, { peer_name: "💻 外2" }), got("a", 2, { peer_name: "💻 外2" }), got("b", 3, { peer: "s1", peer_name: "💻 外" }), ev("b", 4)]);
  expect(shape(items)).toEqual(["sep b", "ev b", "sep ←💻 外", "msg b", "sep ←💻 外2", "msg a (送り先なし)", "th[msg a]", "sep a", "ev a"]);
  expect(items[0]).toMatchObject({ persona: "b", from: null });
  expect(items[2]).toMatchObject({ persona: null, from: { peer: "s1" } });
});

test("連絡係から届いたメッセージは、受け手の段の記録の行にし、返事の起点にも返事にもしない（#1103）", () => {
  const notice = (persona: string, at: number) => ev(persona, at, { kind: "talk", tags: ["talk"], direction: "received", peer: null, peer_name: "🦜 連絡係", from_persona: null });
  // 同じ人格へ続けて知らせても、間の記録をぶら下げず、受け手の段に時刻の順に並べる
  expect(shape(buildTimeline([notice("a", 0), ev("a", 1), notice("a", 2)]))).toEqual(["sep a", "ev a", "ev a", "ev a"]);
  // ほかの二人の返事の塊を切らない
  expect(shape(buildTimeline([talk("a", 0, "b"), notice("a", 1), talk("b", 2, "a")]))).toEqual(["sep a", "msg a (送り先なし)", "th[ev a, msg b]"]);
  expect(isLiaison(notice("a", 0))).toBe(true);
  // 送り主が den の人格なら、名前が同じでも連絡係ではない
  expect(isLiaison(homeEvent({ seq: 1, at: 0, kind: "talk", scope: "den", from_persona: "x", from_name: "🦜 連絡係", to_persona: "a" }))).toBe(false);
  expect(isLiaison(homeEvent({ seq: 1, at: 0, kind: "talk", scope: "den", from_persona: null, from_name: "🦜 連絡係", to_persona: "a" }))).toBe(true);
});

test("質問のバッジは、聞いた時刻の位置に、質問した人格の段に置く。同じ人格の記録と続けば段を分けない", () => {
  const q = (id: number, persona: string, at: number) => ({ id: `#q${id}`, persona, text: "どうしますか", state: "waiting", asked_at: at * MIN });
  const items = buildTimeline([ev("a", 1), ev("b", 3), ev("a", 5)], { questions: [q(1, "a", 2), q(2, "b", 4), q(3, "c", 6)] });
  const short = items.map((it) => (it.kind === "q" ? `q ${it.q.persona}` : shape([it])[0]));
  expect(short).toEqual(["sep c", "q c", "sep a", "ev a", "sep b", "q b", "ev b", "sep a", "q a", "ev a"]);
  expect(items.filter((it) => it.kind === "q").map((it) => it.key)).toEqual(["q3", "q2", "q1"]);
});

test("人格の操作と組になる見回りの記録（マージ・閉じ）は除き、人格の操作の行だけを出す。人格の操作を渡さなければ見回りを出す（#1010）", () => {
  const url = "https://github.com/example/den/pull/79";
  const url2 = "https://github.com/example/den/pull/80";
  // 見回りの記録は実物と同じく、人格を持たないリポジトリの記録（scope: "repo"）
  const patrol = (at: number, text: string, url: string) => ({ seq: ++seq, at: at * MIN, kind: "pr", text, url, tags: ["github"], persona: null, scope: "repo", repo: "den" });
  const own = ev("a", 2, { kind: "github", text: "PR #79 を閉じた", url, tags: ["github"] });
  const seen = patrol(3, "PR #79 が閉じられた", url);
  const merge = ev("a", 5, { kind: "github", text: "PR #80 をマージ", url: url2, tags: ["github"] });
  const merged = patrol(4, "PR #80 がマージされた", url2);
  const rows = (items: any[]) => items.filter((it) => it.kind === "ev").map((it) => it.e.text);
  expect(rows(buildTimeline([ev("a", 1), own, seen, merged, merge]))).toEqual(["PR #80 をマージ", "PR #79 を閉じた", "a の操作"]);
  // 見回りの行（リポジトリの段）が抜けて、前後の人格の項目は 1 つの段にまとまる
  const after = ev("a", 4);
  expect(shape(buildTimeline([ev("a", 1), own, seen, after]))).toEqual(["sep a", "ev a", "ev a", "ev a"]);
  const lone = buildTimeline([ev("a", 1), seen, after]);
  expect(lone.filter((it) => it.kind === "sep").map((it: any) => (it.shared ? `repo:${it.shared.repo}` : it.persona))).toEqual(["a", "repo:den", "a"]);
  // 絞り込みで人格の操作を隠したら、見回りを出す
  expect(rows(buildTimeline([ev("a", 1), seen, merged]))).toEqual(["PR #80 がマージされた", "PR #79 が閉じられた", "a の操作"]);
});

test("文の中の番号を分ける。#n・PR #n・owner/repo#n を検出し、&#1・a/#1・##1・URL の中は検出しない（#662）", () => {
  expect(refParts("#621 の PR #622 の見た目")).toEqual([
    { text: "#621", repo: null, number: 621, pr: false },
    " の ",
    { text: "PR #622", repo: null, number: 622, pr: true },
    " の見た目",
  ]);
  expect(refParts("cognitom/den#12 と PR#85")).toEqual([
    { text: "cognitom/den#12", repo: "cognitom/den", number: 12, pr: false },
    " と ",
    { text: "PR#85", repo: null, number: 85, pr: true },
  ]);
  expect(refParts("&#1 a/#1 ##1 APR #3")).toEqual(["&#1 a/#1 ##1 APR ", { text: "#3", repo: null, number: 3, pr: false }]);
  expect(refParts("https://github.com/o/r/pull/9#issuecomment-1 を見て #4")).toEqual(["https://github.com/o/r/pull/9#issuecomment-1 を見て ", { text: "#4", repo: null, number: 4, pr: false }]);
  expect(refParts("番号なし")).toEqual(["番号なし"]);
  expect(refParts("#q12 と #0")).toEqual(["#q12 と #0"]);
});

test("issue・PR の URL を読む（#662）", () => {
  expect(urlRef("https://github.com/cognitom/den/pull/622/files")).toEqual({ repo: "cognitom/den", number: 622, pr: true });
  expect(urlRef("https://github.com/cognitom/den/issues/621#issuecomment-1")).toEqual({ repo: "cognitom/den", number: 621, pr: false });
  expect(urlRef("https://github.com/cognitom/den/commit/abc")).toBeNull();
  expect(urlRef(null)).toBeNull();
});
