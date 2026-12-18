// コンソールが den の結果を state に合わせる関数（panel/apply.js）。DOM なしで試す。
import { expect, test } from "bun:test";
import {
  applyList, applyListError, applyMerge, applyTeam, applyTeamOlder, applyWork, buildStream, byMember,
  canFlagMenu, clearMergeError, closedPulls, externalOf, flaggedOf, isTalkFact, isTalkMessage, keptFlagMenu, settleFlags, holderAt, laterOf, mergeHolders, mergeOf,
  patchEdits, patchTitles, peerLabel, sharedEvents, startMerge, tailStatus, talkMessages, talkStatuses, timeLines, untitledWork,
} from "../panel/apply.js";

type Merge = { mode: string; issues: number[]; rev: number };
type State = Record<string, any>;

const initial = (): State => ({ phase: "loading", personas: [], daemon: null, startedAt: null, merges: {}, work: null, workError: null });
/** 浅く混ぜる（store の set と同じ）。 */
const apply = (state: State, patch: State): State => ({ ...state, ...patch });
const persona = (id: string, merge?: Partial<Merge>) => ({ id, repo: id.split("--")[0], state: "online", merge });
const list = (personas: object[], daemon: object = { started_at: 1000 }) => ({ payload: { personas, daemon } });
const shownMerge = (state: State, id: string) => mergeOf(state.merges, state.personas.find((p: { id: string }) => p.id === id) ?? { id });

test("マージ権の持ち主: ほかの人格はメインを先に、担当を id の順に並べる（一覧の並びによらない）", () => {
  const me = persona("a--m", { mode: "issues", issues: [] });
  const ps = ["a--z", "a", "a--b"].map((id) => ({ ...persona(id, { mode: "issues", issues: [1] }), role: id.includes("--") ? id.split("--")[1] : null }));
  expect(holderAt(mergeHolders({}, [me, ...ps], me), 1).others.map((q: { id: string }) => q.id)).toEqual(["a", "a--b", "a--z"]);
  expect(holderAt(mergeHolders({}, [...ps].reverse(), me), 1).others.map((q: { id: string }) => q.id)).toEqual(["a", "a--b", "a--z"]);
});

test("一覧を当てると、人格・den・時刻を入れて ready にする", () => {
  const s = apply(initial(), applyList(initial(), list([persona("a")]), 9));
  expect(s.phase).toBe("ready");
  expect(s.personas.map((p: { id: string }) => p.id)).toEqual(["a"]);
  // 届いた時刻
  expect(s.updatedAt).toBe(9);
  expect(s.startedAt).toBe(1000);
});

test("一覧の失敗: 許可の問題なら出せない理由、一覧を出した後なら一時的な失敗", () => {
  expect(applyListError(initial(), { code: "needs_reauth" })).toMatchObject({ phase: "blocked", personas: [] });
  // 一覧を出した後のログイン切れも、出せない理由として出す（一時的な失敗にしない）
  expect(applyListError({ ...initial(), phase: "ready" }, { code: "needs_reauth" })).toMatchObject({ phase: "blocked", personas: [] });
  expect(applyListError({ ...initial(), phase: "ready" }, { code: "upstream_error" })).toEqual({ trouble: { code: "upstream_error" } });
  expect(applyListError(initial(), { code: "upstream_error" })).toMatchObject({ phase: "blocked" });
});

test("「要検討」: 押した値は、届いた list_work のリビジョンが set_later の返したリビジョンに届くまで当て、届いたら list_work の値に戻す", () => {
  const work = (rev: number, later: boolean) => ({ work_rev: rev, issues: [{ number: 7, later }], pulls: [], closed_pulls: [] });
  let s = apply({ ...initial(), laterOver: {} }, applyWork({ ...initial(), laterOver: {} }, work(3, false)));
  const issue = () => s.work.issues[0];
  expect(laterOf(s, issue())).toBe(false);
  // 呼んでいる間（rev が null）は押した値
  s = apply(s, { laterOver: { 7: { later: true, rev: null } } });
  s = apply(s, applyWork(s, work(3, false)));
  expect(laterOf(s, issue())).toBe(true);
  // 返ったリビジョン（4）より古い list_work が届いても、押した値のまま
  s = apply(s, { laterOver: { 7: { later: true, rev: 4 } } });
  s = apply(s, applyWork(s, work(3, false)));
  expect(laterOf(s, issue())).toBe(true);
  expect(s.laterOver).toEqual({ 7: { later: true, rev: 4 } });
  // 届いたら押した値を外し、list_work の値を使う
  s = apply(s, applyWork(s, work(4, true)));
  expect(s.laterOver).toEqual({});
  expect(laterOf(s, issue())).toBe(true);
});

test("「外から」: 受け入れた値は、届いた list_work のリビジョンが accept_issue の返したリビジョンに届くまで当て（「外から」でも「要検討」でもない）、届いたら list_work の値に戻す", () => {
  const work = (rev: number, external: boolean, later = false) => ({ work_rev: rev, issues: [{ number: 7, external, later }], pulls: [], closed_pulls: [] });
  let s = apply({ ...initial(), laterOver: {} }, applyWork({ ...initial(), laterOver: {} }, work(3, true, true)));
  const issue = () => s.work.issues[0];
  expect(externalOf(s, issue())).toBe(true);
  expect(laterOf(s, issue())).toBe(true);
  // 呼んでいる間（rev が null）は受け入れた値
  s = apply(s, { laterOver: { 7: { later: false, rev: null, accepted: true } } });
  s = apply(s, applyWork(s, work(3, true, true)));
  expect(externalOf(s, issue())).toBe(false);
  expect(laterOf(s, issue())).toBe(false);
  // 返ったリビジョン（4）より古い list_work が届いても、受け入れた値のまま
  s = apply(s, { laterOver: { 7: { later: false, rev: 4, accepted: true } } });
  s = apply(s, applyWork(s, work(3, true)));
  expect(externalOf(s, issue())).toBe(false);
  // 届いたら外し、list_work の値を使う（受け入れた後に外から書き換えられれば、また「外から」）
  s = apply(s, applyWork(s, work(4, true)));
  expect(s.laterOver).toEqual({});
  expect(externalOf(s, issue())).toBe(true);
  // 「要検討」の押した値は「外から」を変えない
  s = apply(s, { laterOver: { 7: { later: false, rev: null } } });
  expect(externalOf(s, issue())).toBe(true);
});

test("「要検討」: den が起動し直したら、押した値（返ったリビジョンで待っているもの）を捨てる。呼んでいる間のものと、起動し直していない一覧では残す", () => {
  const s = { ...initial(), startedAt: 1000, laterOver: { 7: { later: true, rev: 40 }, 8: { later: false, rev: null } } };
  expect(applyList(s, list([], { started_at: 1000 }))).not.toHaveProperty("laterOver");
  expect(applyList(s, list([], { started_at: 900 }))).not.toHaveProperty("laterOver");
  expect((applyList(s, list([], { started_at: 2000 })) as State).laterOver).toEqual({ 8: { later: false, rev: null } });
});

/** 閉じた PR。番号が大きいほど新しく閉じた。 */
const closedPr = (number: number, state = "merged") => ({ number, state, closed_at: number * 1000, title: `PR ${number}` });

test("閉じた PR: list_work の直近の分を閉じた時刻の新しい順に並べ、開き直した PR と形の崩れたものを外す", () => {
  expect(closedPulls({ pulls: [{ number: 9, state: "open" }], closed_pulls: [closedPr(8), closedPr(10), closedPr(9), closedPr(7, "closed"), closedPr(6, "open"), null] }))
    .toEqual([closedPr(10), closedPr(8), closedPr(7, "closed")]);
  expect(closedPulls(null)).toEqual([]);
});

test("タイトルを当てる: 手元にある記録にタイトルだけを当て、並びはそのまま。タイトルが変わった記録がなければ null", () => {
  const ev = (seq: number, extra = {}) => ({ seq, at: seq, kind: "github", text: `PR #${seq} を作成`, tags: ["github"], ...extra });
  const local = [ev(3), ev(2), ev(1, { title: "前の題" })];
  // タイトルのほかのフィールドは当てない。手元にない記録は足さない
  const out = patchTitles(local, [ev(2, { title: "題", text: "変えた見出し" }), ev(9, { title: "外" }), ev(1, { title: "前の題" })]);
  expect(out).toEqual([ev(3), ev(2, { title: "題" }), ev(1, { title: "前の題" })]);
  expect(out![0]).toBe(local[0]);
  expect(out![2]).toBe(local[2]);
  expect(patchTitles(local, [ev(2), ev(1, { title: "前の題" })])).toBeNull();
  expect(patchTitles(local, [])).toBeNull();
});

test("タイトルのない github・pr の記録を見分ける", () => {
  expect(untitledWork({ kind: "github" })).toBe(true);
  expect(untitledWork({ kind: "pr", title: "" })).toBe(true);
  expect(untitledWork({ kind: "pr", title: "題" })).toBe(false);
  expect(untitledWork({ kind: "web" })).toBe(false);
});

test("遅れて届いた結果: 今持っている rev より小さい merge は当てない", () => {
  let s = apply(initial(), applyList(initial(), list([persona("a", { mode: "all", rev: 5 })])));
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 4 })])));
  expect(shownMerge(s, "a").mode).toBe("all");
  // 同じ rev 以上は当てる
  s = apply(s, applyList(s, list([persona("a", { mode: "issues", issues: [3, 1, 3], rev: 5 })])));
  expect(shownMerge(s, "a")).toEqual({ mode: "issues", issues: [1, 3], rev: 5 });
});

test("送信中: 押した値を出し、届いた一覧では消さない。終わったら返ってきた値を出す", () => {
  let s = apply(initial(), applyList(initial(), list([persona("a", { mode: "none", rev: 5 })])));
  s = apply(s, startMerge(s, "a", { mode: "all", issues: [], rev: 0 }));
  expect(shownMerge(s, "a").mode).toBe("all");
  // 送る前に den が返した一覧が、送っている間に届く
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 5 })])));
  expect(shownMerge(s, "a").mode).toBe("all");
  expect(s.merges.a.sending).not.toBeNull();
  s = apply(s, applyMerge(s, "a", { merge: { mode: "all", issues: [], rev: 6 } }));
  expect(s.merges.a).toEqual({ value: { mode: "all", issues: [], rev: 6 }, sending: null, error: "" });
  // set_merge より前に den が返した結果は、後から届いても当てない
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 5 })])));
  expect(shownMerge(s, "a").mode).toBe("all");
});

test("送信の失敗: 元の値に戻し、理由を持つ。次に押したら理由を消す", () => {
  let s = apply(initial(), applyList(initial(), list([persona("a", { mode: "issues", issues: [2], rev: 5 })])));
  s = apply(s, startMerge(s, "a", { mode: "all", issues: [], rev: 0 }));
  s = apply(s, applyMerge(s, "a", { error: "オフラインです" }));
  expect(shownMerge(s, "a")).toEqual({ mode: "issues", issues: [2], rev: 5 });
  expect(s.merges.a.error).toBe("オフラインです");
  expect(apply(s, clearMergeError(s, "a")).merges.a.error).toBe("");
  expect(apply(s, startMerge(s, "a", { mode: "none", issues: [], rev: 0 })).merges.a.error).toBe("");
});

test("den の起動し直し: 起動時刻が新しくなったら、rev が小さくても届いた値を当てる", () => {
  let s = apply(initial(), applyList(initial(), list([persona("a", { mode: "all", rev: 50 })], { started_at: 1000 })));
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 1 })], { started_at: 2000 })));
  expect(shownMerge(s, "a").mode).toBe("none");
  expect(s.startedAt).toBe(2000);
  // 起動し直す前の den の一覧（キャッシュ）が後から届いても、マージ権は当てず、起動時刻も戻さない
  s = apply(s, applyList(s, list([persona("a", { mode: "all", rev: 50 })], { started_at: 1000 })));
  expect(shownMerge(s, "a").mode).toBe("none");
  expect(s.startedAt).toBe(2000);
  // 起動し直した後も rev で比べる
  s = apply(s, applyList(s, list([persona("a", { mode: "issues", rev: 2 })], { started_at: 2000 })));
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 1 })], { started_at: 2000 })));
  expect(shownMerge(s, "a").mode).toBe("issues");
});

test("den の起動し直しでも、送っている値は残す", () => {
  let s = apply(initial(), applyList(initial(), list([persona("a", { mode: "none", rev: 50 })], { started_at: 1000 })));
  s = apply(s, startMerge(s, "a", { mode: "all", issues: [], rev: 0 }));
  s = apply(s, applyList(s, list([persona("a", { mode: "none", rev: 1 })], { started_at: 2000 })));
  expect(s.merges.a.sending).toEqual({ mode: "all", issues: [], rev: 0 });
  expect(s.merges.a.value.rev).toBe(1);
});

test("合わせ方の関数は、今の state を書き換えない", () => {
  const s = apply(initial(), applyList(initial(), list([persona("a", { mode: "all", rev: 5 })])));
  const before = structuredClone(s);
  applyList(s, list([persona("a", { mode: "none", rev: 9 })], { started_at: 3000 }));
  applyMerge(startMerge(s, "a", { mode: "none", issues: [], rev: 0 }) as State, "a", { merge: { mode: "none", rev: 9 } });
  expect(s).toEqual(before);
});

/* ---------- 記録とメンバーの列の流れ ---------- */

const seqsOf = (events: { seq: number }[]) => events.map((e) => e.seq);
const MIN = 60_000;
const msg = (id: number, at: number, rev = id, extra: State = {}) => ({ id, rev, at, direction: "received", peer: "b", peer_name: "b", digest: `m${id}`, ...extra });
const ev =(seq: number, at: number) => ({ seq, at, kind: "den", text: `e${seq}`, tags: ["den"] });
/** 流れを「段:相手」「m<id>」「e<seq>」（まとめた行は「e<seq>x<数>」）「q<番号>」「l…」の並びにする。 */
const row = (items: State[]) => items.map((it) =>
  it.kind === "sep" ? `段:${it.m.peer ?? it.m.peer_name}` : it.kind === "msg" ? `m${it.m.id}` : it.kind === "ev" ? `e${it.e.seq}${it.n ? `x${it.n}` : ""}` : it.key);

/** メッセージの記録（全体の talk）と、それを指す事実の記録。 */
const talkEv = (seq: number, at: number, extra: State = {}) => ({ seq, at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", from_persona: "b", to_persona: "a", body: `本文 ${seq}`, ...extra });
const factEv = (seq: number, at: number, message: number, extra: State = {}) => ({ seq, at, kind: "talk", text: "b にメッセージ", tags: ["talk"], direction: "sent", peer: "b", message, ...extra });

test("リポジトリ 1 つ分の記録: after が null なら追加読み込みした分も捨てて置き換え、差分なら新しい側に足して、届き方と書き換えを当てる", () => {
  const push = (data: State) => ({ repo: "a", more: false, updated: [], edits: [], events: [], versions: { started: 1, events: 0, event_edits: 0 }, ...data });
  const first: State = applyTeam(null, push({ after: null, more: true, events: [talkEv(12, 12), ev(11, 11)] }));
  expect(seqsOf(first.events)).toEqual([12, 11]);
  expect(first.more).toBe(true);
  // 読んでいる間に届いた書き換えは、足す古い記録にも当てる
  const missed = push({ after: 12, edits: [{ seq: 9, rev: 3, digest: "直した" }] });
  const read: State = applyTeamOlder(first, { events: [ev(10, 10), talkEv(9, 9)], more: false }, [missed]);
  expect(seqsOf(read.events)).toEqual([12, 11, 10, 9]);
  expect(read.events[3].digest).toBe("直した");
  expect(read.more).toBe(false);
  const versions = { started: 1, events: 13, event_edits: 4 };
  const next: State = applyTeam(read, push({ after: 12, events: [ev(13, 13)], updated: [talkEv(12, 12, { status: "refused" }), talkEv(5, 5)], edits: [{ seq: 12, rev: 4, digest: "要約" }], versions }));
  expect(seqsOf(next.events)).toEqual([13, 12, 11, 10, 9]);
  expect(next.events[1]).toMatchObject({ status: "refused", digest: "要約", edit_rev: 4 });
  expect(next.more).toBe(false);
  expect(next.versions).toEqual(versions);
  expect(seqsOf(applyTeam(next, push({ after: null, more: true, events: [ev(30, 30)] })).events)).toEqual([30]);
  // 手元がないときの差分と、別のリポジトリの差分は当てない
  expect(applyTeam(null, push({ after: 12, events: [ev(13, 13)] }))).toBeNull();
  expect(applyTeam(next, push({ repo: "b", after: 13, events: [ev(14, 14)] }))).toBe(next);
});

test("リポジトリ 1 つ分の記録を人格ごとに分ける: メッセージは送り主と宛先の両方に、人格のない記録はどこにも入れない", () => {
  const own = (seq: number, persona: string | null) => ({ ...ev(seq, seq), persona });
  const by = byMember([own(5, "a"), talkEv(4, 4), own(3, null), own(2, "b"), talkEv(1, 1, { from_persona: "a", to_persona: "a" })]);
  expect([...by].map(([id, events]) => [id, seqsOf(events)])).toEqual([["a", [5, 4, 1]], ["b", [4, 2]]]);
});

test("会話は記録の並びのメッセージの記録から 1 通 1 件で作り、届き方は事実の記録から添える", () => {
  const events = [
    factEv(6, 300, 5, { text: "b にメッセージ（届かず）", tags: ["talk", "alert"] }),
    talkEv(5, 300, { from_persona: "a", to_persona: "b", to_name: "💻 b" }),
    factEv(4, 100, 2, { direction: "received", peer: "b" }),
    ev(3, 200),
    talkEv(2, 100, { from_name: "表示B", digest: "要約", act: "report", flaggable: true }),
  ];
  const messages = talkMessages(events, "a");
  expect(messages.map((m: State) => [m.id, m.direction, m.peer, m.peer_name, m.status, m.digest ?? null])).toEqual([
    [2, "received", "b", "表示B", "delivered", "要約"],
    [5, "sent", "b", "💻 b", "undelivered", null],
  ]);
  // 同じ並びなら作り直さない
  expect(talkMessages(events, "a")).toBe(messages);
  expect(talkStatuses(events)).toEqual(new Map([[5, "undelivered"], [2, "delivered"]]));
  // 受けた側の事実の記録があれば、届かずの記録より届いたを先にする
  expect(talkStatuses([factEv(9, 1, 5, { direction: "received" }), factEv(8, 1, 5, { text: "b にメッセージ（断られた）" })])).toEqual(new Map([[5, "delivered"]]));
  expect(tailStatus("x にメッセージ（断られた）")).toBe("refused");
  expect(tailStatus("x にメッセージ")).toBeNull();
  expect(isTalkMessage(events[1])).toBe(true);
  expect(isTalkFact(events[0])).toBe(true);
  expect(isTalkFact(events[1])).toBe(false);
});

test("書き換え（edits）は、手元の記録のタイトルと要約とフラグに当て、当てたリビジョンを edit_rev に持つ。null はフィールドを外す", () => {
  const local = [talkEv(5, 1, { digest: "前" }), ev(3, 1), talkEv(2, 1)];
  const out = patchEdits(local, [{ seq: 2, rev: 4, digest: "要約", act: "report", flaggable: true }, { seq: 5, rev: 5, digest: null, flagged_at: 100 }, { seq: 9, rev: 6, title: "外" }])!;
  expect(out[0]).toMatchObject({ seq: 5, edit_rev: 5, flagged_at: 100 });
  expect(out[0]).not.toHaveProperty("digest");
  expect(out[1]).toBe(local[1]);
  expect(out[2]).toMatchObject({ seq: 2, edit_rev: 4, digest: "要約", act: "report", flaggable: true });
  expect(patchEdits(local, [{ seq: 9, rev: 1, title: "外" }])).toBeNull();
  // リビジョンのない書き換えも当てる（edit_rev は付けない）
  expect(patchEdits(local, [{ seq: 3, title: "版がない" }])![1]).toEqual({ ...local[1], title: "版がない" });
  expect(patchEdits(local, [{ title: "seq がない" }])).toBeNull();
});

test("流れは古い順。段は会話の相手が変わったときだけ出し、記録をはさんでも同じ相手なら続ける", () => {
  const H = 60 * MIN;
  const events = [ev(3, 3 * H), ev(2, 30 * MIN), ev(1, 10 * MIN)]; // 新しい順
  const messages = [
    msg(1, 0),
    msg(2, 20 * MIN),
    msg(3, 40 * MIN, 3, { peer: null, peer_name: "外" }),
    msg(4, 3 * H + 30 * MIN, 4, { peer: null, peer_name: "外" }),
  ];
  expect(row(buildStream(events, messages))).toEqual(["段:b", "m1", "e1", "m2", "e2", "段:外", "m3", "e3", "m4"]);
  // 同じ時刻なら記録を先に置く
  expect(row(buildStream([ev(1, 0)], [msg(1, 0)]))).toEqual(["e1", "段:b", "m1"]);
  // 段の key は次の項目に結び付く
  expect(buildStream([], [msg(1, 0)]).map((it: State) => it.key)).toEqual(["sm1", "m1"]);
});

test("流れは、絞り込みの前の並びで隣り合う同じ記録（ルール・種類・文・リンク先・タグが同じ）を 1 行にまとめ、一番新しい記録と seq の並びと数を持つ", () => {
  const run = (seq: number, at: number, extra: State = {}) => ({ seq, at, kind: "command", rule: "docker-compose", text: "docker compose を実行", tags: ["docker"], ...extra });
  // 続く 3 件は 1 行。key は一番古い記録、記録は一番新しいもの
  const got = buildStream([run(3, 3 * MIN), run(2, 2 * MIN), run(1, MIN)], []);
  expect(row(got)).toEqual(["e3x3"]);
  expect(got[0].key).toBe("e1");
  expect(got[0].seqs).toEqual([1, 2, 3]);
  // 文・ルール・種類・リンク先・タグのどれかが違う記録はまとめない
  expect(row(buildStream([run(3, 3 * MIN, { text: "docker compose up" }), run(2, 2 * MIN), run(1, MIN)], []))).toEqual(["e2x2", "e3"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: "docker-run" }), run(1, MIN)], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { kind: "den" }), run(1, MIN)], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, kind: "den" }), run(1, MIN, { rule: undefined })], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, kind: "docker-compose" }), run(1, MIN)], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { url: "https://example.com/?q=b" }), run(1, MIN, { url: "https://example.com/?q=a" })], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { tags: ["docker", "alert"] }), run(1, MIN)], []))).toEqual(["e1", "e2"]);
  // ルールのない記録どうしは、種類・文・リンク先・タグが同じならまとめる
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, url: "https://example.com/" }), run(1, MIN, { rule: undefined, url: "https://example.com/" })], []))).toEqual(["e2x2"]);
  // 間に別の記録か会話があればまとめない
  expect(row(buildStream([run(3, 3 * MIN), ev(2, 2 * MIN), run(1, MIN)], []))).toEqual(["e1", "e2", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [msg(1, 2 * MIN)]))).toEqual(["e1", "段:b", "m1", "e3"]);
  // 続きは絞り込みの前の並び（all）で決める。絞り込みで隠した記録か会話をはさんだ記録はまとめない
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [], { all: { events: [run(3, 3 * MIN), ev(2, 2 * MIN), run(1, MIN)], messages: [] } }))).toEqual(["e1", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [], { all: { events: [run(3, 3 * MIN), run(1, MIN)], messages: [msg(1, 2 * MIN)] } }))).toEqual(["e1", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(2, 2 * MIN)], [], { all: { events: [run(3, 3 * MIN), run(2, 2 * MIN), ev(1, MIN)], messages: [] } }))).toEqual(["e3x2"]);
  // サブエージェント（agent）が違えば、人格とサブエージェントの同じ操作もまとめない。同じサブエージェントならまとめる（#811）
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN)], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN, { agent: "a2" })], []))).toEqual(["e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN, { agent: "a1" })], []))).toEqual(["e2x2"]);
  // サブエージェントの結果の要約の記録は、同じサブエージェントでもまとめない
  const back = (seq: number, at: number) => run(seq, at, { kind: "tool", rule: undefined, text: "サブエージェントが返した", tags: ["claude"], agent: "a1", summary: `要約 ${seq}` });
  expect(row(buildStream([back(2, 2 * MIN), back(1, MIN)], []))).toEqual(["e1", "e2"]);
});

test("質問のカードは聞いた時刻に置き、同じ記録の続きを切る。後の会話では相手の段を出し直す", () => {
  const q = (num: number, at: number, persona = "a") => ({ id: `#q${num}`, persona, asked_at: at, text: `q${num}`, choices: [], state: "waiting" });
  expect(row(buildStream([], [msg(1, 0), msg(2, 2 * MIN)], { questions: [q(12, MIN)] }))).toEqual(["段:b", "m1", "q12", "段:b", "m2"]);
  expect(row(buildStream([ev(2, 3 * MIN), ev(1, 0)], [], { questions: [q(12, MIN), q(13, 4 * MIN)] }))).toEqual(["e1", "q12", "e2", "q13"]);
  // 同じ時刻なら記録、会話、カードの順
  expect(row(buildStream([ev(1, 0)], [msg(1, 0)], { questions: [q(12, 0)] }))).toEqual(["e1", "段:b", "m1", "q12"]);
  // カードをはさんだ同じ記録はまとめない
  const run = (seq: number, at: number) => ({ seq, at, kind: "command", rule: "docker-compose", text: "docker compose を実行", tags: ["docker"] });
  expect(row(buildStream([run(3, 3 * MIN), run(2, 2 * MIN), run(1, MIN)], [], { questions: [q(12, 2.5 * MIN)] }))).toEqual(["e2x2", "q12", "e3"]);
});

test("点線は、リポジトリと全体の記録の間が 10 分以上あいた所に 1 本ずつ入れる。記録が増えても、ほかの点線は変わらない", () => {
  const shared = (seq: number, at: number) => ({ ...ev(seq, at), persona: null, scope: "repo" });
  const noon = new Date(2026, 5, 10, 12).getTime();
  const events = [shared(5, noon + 24 * 60 * MIN), shared(4, noon + 30 * MIN), shared(3, noon + 19 * MIN), shared(2, noon + 9 * MIN), shared(1, noon)];
  const lines = timeLines(events);
  expect(lines).toEqual([
    { key: "l1", at: noon, day: true },
    { key: "l3", at: noon + 19 * MIN, day: false },
    { key: "l4", at: noon + 30 * MIN, day: false },
    { key: "l5", at: noon + 24 * 60 * MIN, day: true },
  ]);
  // 新しい記録が続いても、古い記録を足しても、前からある点線は同じ
  expect(timeLines([shared(6, noon + 24 * 60 * MIN + MIN), ...events])).toEqual(lines);
  expect(timeLines([...events, shared(0, noon - 60 * MIN)]).slice(1)).toEqual([{ ...lines[0]!, day: false }, ...lines.slice(1)]);
  expect(timeLines(null)).toEqual([]);
  // 人格の記録とメッセージの記録は、出来事の列に入れない
  expect(sharedEvents([{ ...ev(3, 0), persona: "a" }, talkEv(2, 0), shared(1, 0)]).map((e: State) => e.seq)).toEqual([1]);
  // レポートの記録も入れない
  expect(sharedEvents([{ ...shared(2, 0), tags: ["den", "report"] }, { ...shared(1, 0), tags: ["den"] }]).map((e: State) => e.seq)).toEqual([1]);
});

test("点線は、どの流れにも全部を同じ順に入れる。その時刻以後の項目の前に置き、後の会話では相手の段を出し直す", () => {
  const lines = [0, 10, 20, 30].map((n) => ({ key: `l${n}`, at: n * MIN, day: false }));
  expect(row(buildStream([], [], { lines }))).toEqual(["l0", "l10", "l20", "l30"]);
  expect(row(buildStream([], [msg(1, 5 * MIN), msg(2, 6 * MIN), msg(3, 25 * MIN)], { lines }))).toEqual(["l0", "段:b", "m1", "m2", "l10", "l20", "段:b", "m3", "l30"]);
  // 同じ時刻の記録は点線の後。点線をはさんだ同じ記録はまとめない
  const run = (seq: number, at: number) => ({ seq, at, kind: "command", rule: "docker", text: "docker を実行", tags: ["docker"] });
  expect(row(buildStream([run(3, 10 * MIN), run(2, 9 * MIN), run(1, 8 * MIN)], [], { lines }))).toEqual(["l0", "e2x2", "l10", "e3", "l20", "l30"]);
});

test("流れは、自分の操作と組になる見回りの記録（閉じた・マージした）を、どちらの順でも除いて 1 行にする", () => {
  const url = "https://github.com/example/den/pull/437";
  const row = (items: State[]) => items.filter((it) => it.kind === "ev").map((it) => `e${it.e.seq}${it.n ? `x${it.n}` : ""}`);
  const gh = (seq: number, at: number, text: string, extra: State = {}) => ({ seq, at, kind: "github", rule: "state", text, url, tags: ["github"], ...extra });
  const pr = (seq: number, at: number, text: string, extra: State = {}) => ({ seq, at, kind: "pr", text, url, tags: ["github"], ...extra });
  for (const [own, seen] of [["PR #437 を閉じた", "PR #437 が閉じられた"], ["PR #437 をマージ", "PR #437 がマージされた"]] as const) {
    // 自分の操作が先・見回りが先（記録は新しい順に渡す）
    expect(row(buildStream([pr(2, 2 * MIN, seen), gh(1, MIN, own)], []))).toEqual(["e1"]);
    expect(row(buildStream([gh(2, 2 * MIN, own), pr(1, MIN, seen, { url: url.toUpperCase() })], []))).toEqual(["e2"]);
    // 失敗した操作、別の PR、10 分を超えたものとは組にしない
    expect(row(buildStream([pr(2, 2 * MIN, seen), gh(1, MIN, own, { failed: 1 })], []))).toEqual(["e1", "e2"]);
    expect(row(buildStream([pr(2, 2 * MIN, seen.replace("437", "438"), { url: url.replace("437", "438") }), gh(1, MIN, own)], []))).toEqual(["e1", "e2"]);
    expect(row(buildStream([pr(2, 12 * MIN, seen), gh(1, MIN, own)], []))).toEqual(["e1", "e2"]);
    // 絞り込みで自分の操作を隠したときは、見回りの記録を出す
    expect(row(buildStream([pr(2, 2 * MIN, seen)], [], { all: { events: [pr(2, 2 * MIN, seen), gh(1, MIN, own)], messages: [] } }))).toEqual(["e2"]);
  }
  // 除いた記録は、続きを分けない
  const run = (seq: number, at: number) => ({ seq, at, kind: "command", rule: "docker-compose", text: "docker compose を実行", tags: ["docker"] });
  const events = [run(4, 4 * MIN), pr(3, 3 * MIN, "PR #437 が閉じられた"), run(2, 2 * MIN), gh(1, MIN, "PR #437 を閉じた")];
  expect(row(buildStream(events, [], { all: { events, messages: [] } }))).toEqual(["e1", "e4x2"]);
  // 続きは絞り込みの前の並びの組で決める。docker だけに絞っても、行のまとまりは変わらない
  expect(row(buildStream([events[0], events[2]], [], { all: { events, messages: [] } }))).toEqual(["e4x2"]);
  // 自分の操作を隠して出した見回りの記録どうしは、まとめない
  const closes = [pr(3, 3 * MIN, "PR #437 が閉じられた"), gh(2, 2 * MIN, "PR #437 を閉じた"), pr(1, MIN, "PR #437 が閉じられた")];
  expect(row(buildStream([closes[0], closes[2]], [], { all: { events: closes, messages: [] } }))).toEqual(["e1", "e3"]);
});

test("peerLabel: 段の相手の絵文字と名前を 1 つずつにする", () => {
  // den の人格は、その人格の絵文字と peer_name
  expect(peerLabel({ peer: "p1", peer_name: "den" }, { emoji: "🦊" })).toEqual({ emoji: "🦊", name: "den" });
  expect(peerLabel({ peer: "p2", peer_name: "den/デザイン" }, { emoji: "🦊" })).toEqual({ emoji: "🦊", name: "den/デザイン" });
  // den の外で絵文字と空白で始まる名前は、その絵文字を使い名前から外す
  expect(peerLabel({ peer: null, peer_name: "🐙 octo/レビュー" })).toEqual({ emoji: "🐙", name: "octo/レビュー" });
  expect(peerLabel({ peer: null, peer_name: "👩🏽‍💻 work" })).toEqual({ emoji: "👩🏽‍💻", name: "work" });
  expect(peerLabel({ peer: null, peer_name: "❤️ love" })).toEqual({ emoji: "❤️", name: "love" });
  // 一覧にいない den の人格も同じ
  expect(peerLabel({ peer: "gone", peer_name: "🦊 den" }, null)).toEqual({ emoji: "🦊", name: "den" });
  // 絵文字で始まらなければ 💻
  expect(peerLabel({ peer: null, peer_name: "laptop" })).toEqual({ emoji: "💻", name: "laptop" });
  expect(peerLabel({ peer: null, peer_name: "🦊" })).toEqual({ emoji: "💻", name: "🦊" });
  expect(peerLabel({ peer: null, peer_name: null })).toEqual({ emoji: "💻", name: "" });
});

test("peerLabel: 相手の人格がいても、peer_name の頭の絵文字と空白を除き、絵文字は人格のものを使う", () => {
  expect(peerLabel({ peer: "den--調査担当", peer_name: "🦊 den/調査担当" }, { emoji: "🦔" })).toEqual({ emoji: "🦔", name: "den/調査担当" });
  expect(peerLabel({ peer: "x", peer_name: "🇯🇵 tokyo" }, { emoji: "🦊" })).toEqual({ emoji: "🦊", name: "tokyo" });
});

test("peerLabel: 旗の絵文字（地域指示子の 2 文字、タグの並び）も頭の絵文字にする", () => {
  expect(peerLabel({ peer: null, peer_name: "🇯🇵 tokyo/作業" })).toEqual({ emoji: "🇯🇵", name: "tokyo/作業" });
  const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
  expect(peerLabel({ peer: null, peer_name: `${scotland} edinburgh` })).toEqual({ emoji: scotland, name: "edinburgh" });
  const rainbow = "\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}";
  expect(peerLabel({ peer: null, peer_name: `${rainbow} pride` })).toEqual({ emoji: rainbow, name: "pride" });
});

test("peerLabel: 文字の形で出る記号（©・®・™・‼）は、U+FE0F が付かなければ頭の絵文字にしない", () => {
  for (const name of ["© 2026", "® mark", "™ brand", "‼ urgent"]) {
    expect(peerLabel({ peer: null, peer_name: name })).toEqual({ emoji: "💻", name });
  }
  expect(peerLabel({ peer: null, peer_name: "\u{203C}\u{FE0F} urgent" })).toEqual({ emoji: "\u{203C}\u{FE0F}", name: "urgent" });
});

test("peerLabel: 相手の人格がいて peer_name がなければ、人格の表示名と担当名を使う", () => {
  expect(peerLabel({ peer: "den--デザイン", peer_name: null }, { emoji: "🦊", display_name: "den", role: "デザイン" })).toEqual({ emoji: "🦊", name: "den/デザイン" });
  expect(peerLabel({ peer: "den", peer_name: null }, { emoji: "🦊", display_name: "den", role: null })).toEqual({ emoji: "🦊", name: "den" });
  // 一覧にいなければ id
  expect(peerLabel({ peer: "gone", peer_name: null }, null)).toEqual({ emoji: "💻", name: "gone" });
});

test("押した要約のフラグは、返ったリビジョン以上の書き換えが届くまで当て、届いたら外す。呼んでいる間のものは残す", () => {
  const row = (seq: number, edit_rev?: number, flagged_at?: number) => talkEv(seq, seq, { digest: "要約", flaggable: true, ...(edit_rev === undefined ? {} : { edit_rev }), ...(flagged_at === undefined ? {} : { flagged_at }) });
  const events = [row(1, 5), row(2, 6)];
  const state: State = { events, flagOver: { 1: { flagged: true, rev: 7 }, 2: { flagged: true, rev: null } } };
  expect(flaggedOf(state, talkMessages(events, "a")[0])).toBe(true);
  // リビジョン 7 より前の書き換えが届いても外さない
  expect(settleFlags(state.flagOver, [row(1, 6)])).toBe(state.flagOver);
  // リビジョン 7 の書き換えが届いたら外し、記録の値を使う。呼んでいる間（rev が null）の 2 は残す
  const next = patchEdits(events, [{ seq: 1, rev: 7, flagged_at: 100 }])!;
  const settled = settleFlags(state.flagOver, next);
  expect(settled).toEqual({ 2: { flagged: true, rev: null } });
  expect(flaggedOf({ flagOver: settled }, talkMessages(next, "a")[0])).toBe(true);
  // 押したフラグがなければ、そのまま
  const none = {};
  expect(settleFlags(none, events)).toBe(none);
});

test("要約のフラグのメニューは、開いているメッセージが作り直しに入る・消えると閉じ（null）、メニューを出せる形の間は開いたまま", () => {
  const row = (seq: number, digest: string | null, extra: State = {}) => talkEv(seq, seq, { ...(digest === null ? {} : { digest }), flaggable: digest !== null, ...extra });
  const events = [row(2, "代えた要約", { flaggable: false }), row(1, "要約")];
  const state: State = { events, flagOver: {}, flagMenu: 1 };
  expect(keptFlagMenu(state)).toBe(1);
  // 作り直しに入った（digest がない）ら閉じる
  expect(keptFlagMenu({ ...state, events: [row(2, "代えた要約", { flaggable: false }), row(1, null, { flagged_at: 100 })] })).toBeNull();
  // 作り直せない要約でも、フラグが付いていれば開いたまま
  expect(keptFlagMenu({ ...state, flagMenu: 2, events: [row(2, "代えた要約", { flaggable: false, flagged_at: 100 })] })).toBe(2);
  expect(keptFlagMenu({ ...state, flagMenu: 2 })).toBeNull();
  expect(keptFlagMenu({ ...state, flagMenu: 3 })).toBeNull();
  expect(canFlagMenu(state, undefined)).toBe(false);
  expect(keptFlagMenu({ ...state, flagMenu: null })).toBeNull();
});
