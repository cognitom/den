// コンソールが den の結果を state に合わせる関数（panel/apply.js）。DOM なしで試す。
import { expect, test } from "bun:test";
import {
  applyClosed, applyDetail, applyList, applyListError, applyMerge, applyOlder, applyWork, buildStream,
  canFlagMenu, clearMergeError, closedCursor, closedList, externalOf, flaggedOf, hasOlder, isTalkFact, isTalkMessage, keptFlagMenu, settleFlags, holderAt, issuePeople, keptEvents, laterOf, mergeHolders, loadEvents, mergeOf,
  patchEdits, patchFields, patchTitles, peerLabel, stale, startMerge, streamFloor, tailStatus, talkMessages, talkStatuses, untitledWork,
} from "../panel/apply.js";

type Merge = { mode: string; issues: number[]; rev: number };
type State = Record<string, any>;

const initial = (): State => ({ phase: "loading", personas: [], daemon: null, startedAt: null, detail: null, detailError: null, merges: {}, work: null, workError: null, closedHeld: null });
/** 浅く混ぜる（store の set と同じ）。 */
const apply = (state: State, patch: State): State => ({ ...state, ...patch });
const persona = (id: string, merge?: Partial<Merge>) => ({ id, repo: id.split("--")[0], state: "online", merge });
const list = (personas: object[], daemon: object = { started_at: 1000 }) => ({ payload: { personas, daemon } });
const shownMerge = (state: State, id: string) => mergeOf(state.merges, state.personas.find((p: { id: string }) => p.id === id) ?? { id });

test("issue の人格のバッジ:マージ権のある人格を先に、対応中だけの人格を対応中にした順に、人格ごとに 1 つ", () => {
  const me = persona("a", { mode: "issues", issues: [1, 2] });
  const sub = persona("a--x", { mode: "issues", issues: [3] });
  const all = persona("a--y", { mode: "all", issues: [] });
  const other = persona("a--z");
  const members = [me, sub, all, other];
  const holders = mergeHolders({}, members, me);
  const find = (id: string) => members.find((p) => p.id === id);
  const people = (n: number, working: string[], p: object | null = me) =>
    issuePeople(p ? holderAt(holders, n) : null, working.map((id) => ({ id, name: `${id}の名前` })), p, find).map((x: any) => `${x.id}:${x.working ? "w" : ""}${x.merge ? "m" : ""}`);
  expect(people(1, ["a"])).toEqual(["a:wm"]);
  expect(people(2, [])).toEqual(["a:m"]);
  // 対応中にした順によらず、マージ権のある人格が先。「すべて」の人格は対応中のバッジだけ
  expect(people(3, ["a--z", "a--y", "gone", "a--x", "a"])).toEqual(["a--x:wm", "a--z:w", "a--y:w", "gone:w", "a:w"]);
  expect(people(4, [])).toEqual([]);
  // 表示中の人格がいなければ、対応中だけを出す
  expect(people(1, ["a--z"], null)).toEqual(["a--z:w"]);
  // 人格の一覧で引けない人格は persona を null にし、working の name を残す。表示中の人格は一覧で引けなくても p を使う
  const lost = issuePeople(null, [{ id: "gone", name: "a/新入り" }, { id: "me" }], { id: "me" }, () => undefined);
  expect(lost.map((x: any) => [x.id, x.persona?.id ?? null, x.name])).toEqual([["gone", null, "a/新入り"], ["me", "me", "me"]]);
});

test("マージ権の持ち主: ほかの人格はメインを先に、担当を id の順に並べる（一覧の並びによらない）", () => {
  const me = persona("a--m", { mode: "issues", issues: [] });
  const ps = ["a--z", "a", "a--b"].map((id) => ({ ...persona(id, { mode: "issues", issues: [1] }), role: id.includes("--") ? id.split("--")[1] : null }));
  expect(holderAt(mergeHolders({}, [me, ...ps], me), 1).others.map((q: { id: string }) => q.id)).toEqual(["a", "a--b", "a--z"]);
  expect(holderAt(mergeHolders({}, [...ps].reverse(), me), 1).others.map((q: { id: string }) => q.id)).toEqual(["a", "a--b", "a--z"]);
});

test("一覧を当てると、人格・den・時刻を入れて ready にする", () => {
  const s = apply(initial(), applyList(initial(), list([persona("a")]), { scope: "a", now: 9 }));
  expect(s.phase).toBe("ready");
  expect(s.personas.map((p: { id: string }) => p.id)).toEqual(["a"]);
  // 届いた時刻
  expect(s.updatedAt).toBe(9);
  expect(s.startedAt).toBe(1000);
});

test("一覧に表示中の人格がいなければ（おいとま後）、詳細を捨てる", () => {
  const s = apply(initial(), { detail: { id: "a--x" }, detailError: null });
  expect(applyList(s, list([persona("a")]), { scope: "a--x" })).toMatchObject({ detail: null, detailError: null });
  expect(applyList(s, list([persona("a--x")]), { scope: "a--x" })).not.toHaveProperty("detail");
});

test("一覧の失敗: 許可の問題なら出せない理由、一覧を出した後なら一時的な失敗", () => {
  expect(applyListError(initial(), { code: "needs_reauth" })).toMatchObject({ phase: "blocked", personas: [], detail: null });
  // 一覧を出した後のログイン切れも、出せない理由として出す（一時的な失敗にしない）
  expect(applyListError({ ...initial(), phase: "ready" }, { code: "needs_reauth" })).toMatchObject({ phase: "blocked", personas: [] });
  expect(applyListError({ ...initial(), phase: "ready" }, { code: "upstream_error" })).toEqual({ trouble: { code: "upstream_error" } });
  expect(applyListError(initial(), { code: "upstream_error" })).toMatchObject({ phase: "blocked" });
});

test("詳細とその失敗を当てる。一時的な失敗では前の詳細を残す", () => {
  let s = apply(initial(), applyDetail(initial(), { type: "data", result: { payload: persona("a", { mode: "all", rev: 3 }) } }));
  expect(s.detail.id).toBe("a");
  expect(s.merges.a.value).toEqual({ mode: "all", issues: [], rev: 3 });
  expect(applyDetail(s, { type: "error", error: { code: "upstream_error" } })).toEqual({ detailError: { code: "upstream_error" } });
  expect(applyDetail(s, { type: "error", error: { code: "needs_reauth" } })).toMatchObject({ detail: null });
});

test("issue と PR: 取れなくなっても前の結果を残す", () => {
  const s = apply(initial(), applyWork(initial(), { type: "data", result: { payload: { issues: [] } } }));
  expect(applyWork(s, { type: "error", error: { code: "x" } })).toEqual({ workError: { code: "x" } });
});

test("「要検討」: 押した値は、届いた list_work のリビジョンが set_later の返したリビジョンに届くまで当て、届いたら list_work の値に戻す", () => {
  const work = (rev: number, later: boolean) => ({ type: "data", result: { payload: { work_rev: rev, issues: [{ number: 7, later }], pulls: [], closed_pulls: [] } } });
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
  const work = (rev: number, external: boolean, later = false) => ({ type: "data", result: { payload: { work_rev: rev, issues: [{ number: 7, external, later }], pulls: [], closed_pulls: [] } } });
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
const workWith = (closed: object[], more: boolean, pulls: object[] = []) => ({ type: "data", result: { payload: { issues: [], pulls, closed_pulls: closed, closed_more: more } } });

test("閉じた PR: list_work の直近の分に読み足した分を合わせて新しい順に並べ、並びの一番古い PR の続きから読む", () => {
  let s = apply(initial(), applyWork(initial(), workWith([closedPr(10), closedPr(9, "closed"), closedPr(8)], true)));
  expect(closedList(s)).toEqual({ items: [closedPr(10), closedPr(9, "closed"), closedPr(8)], more: true });
  expect(closedCursor(s)).toEqual({ closed_before: 8000, closed_before_number: 8 });
  // 読み足した結果を当てる（読み始めたときの並びを添える）
  const nums = (state: State) => closedList(state).items.map((p: { number: number }) => p.number);
  s = apply(s, applyClosed(s, { closed_pulls: [closedPr(7), closedPr(6)], closed_more: true }, closedList(s).items));
  expect(nums(s)).toEqual([10, 9, 8, 7, 6]);
  expect(closedList(s).more).toBe(true);
  // 読んでいる間に新しく PR が閉じて list_work が届き直しても、並びがつながっていれば当てる
  const asked = closedList(s).items;
  const moved = apply(s, applyWork(s, workWith([closedPr(12), closedPr(11), closedPr(10)], true)));
  const landed = apply(moved, applyClosed(moved, { closed_pulls: [closedPr(5)], closed_more: false }, asked));
  expect(nums(landed)).toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
  expect(closedList(landed).more).toBe(false);
  // 読み足した分がない状態で直近の分が替わり、読み始めたときの一番古い PR が並びから外れても、読み始めたときの並びで続きをつなぐ
  const fresh = apply(initial(), applyWork(initial(), workWith([closedPr(10), closedPr(9), closedPr(8)], true)));
  const before = closedList(fresh).items;
  const shifted = apply(fresh, applyWork(fresh, workWith([closedPr(11), closedPr(10), closedPr(9)], true)));
  expect(nums(apply(shifted, applyClosed(shifted, { closed_pulls: [closedPr(7)], closed_more: true }, before)))).toEqual([11, 10, 9, 8, 7]);
  // 今の並びが読み始めたときの並びと 1 件も重ならなければ、当てない
  const away = apply(fresh, applyWork(fresh, workWith([closedPr(30), closedPr(29), closedPr(28)], true)));
  expect(applyClosed(away, { closed_pulls: [closedPr(7)], closed_more: true }, before)).toEqual({});
  s = apply(s, applyClosed(s, { closed_pulls: [closedPr(5)], closed_more: false }, closedList(s).items));
  expect(closedList(s)).toMatchObject({ more: false });
  expect(nums(s)).toEqual([10, 9, 8, 7, 6, 5]);
  // 読み足した分がないときも、開き直した PR は直近の分から外す
  expect(nums(apply(initial(), applyWork(initial(), workWith([closedPr(10), closedPr(9)], true, [{ number: 9, state: "open" }]))))).toEqual([10]);
  // 新しく閉じた PR が届いても、直近の分とつながっていれば読み足した分を残す。開き直した PR は外す
  s = apply(s, applyWork(s, workWith([closedPr(11), closedPr(10), closedPr(9, "closed")], true, [{ number: 7, state: "open" }])));
  expect(closedList(s).items.map((p: { number: number }) => p.number)).toEqual([11, 10, 9, 8, 6, 5]);
  // 直近の分が読み足した分と 1 件も重ならなければ（間が抜けたかもしれない）、読み足した分を捨てる
  const gap: State = applyWork(s, workWith([closedPr(20), closedPr(19), closedPr(18)], true));
  expect(gap.closedHeld).toBeNull();
  expect(closedList(apply(s, gap))).toEqual({ items: [closedPr(20), closedPr(19), closedPr(18)], more: true });
  // 閉じた PR がまだなければ、件数だけで読む
  expect(closedCursor(initial())).toEqual({});
  expect(closedList(initial())).toEqual({ items: [], more: false });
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
  // 詳細で遅れて届いても同じ
  s = apply(s, applyDetail(s, { type: "data", result: { payload: persona("a", { mode: "none", rev: 2 }) } }));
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
  applyDetail(s, { type: "data", result: { payload: persona("a", { mode: "none", rev: 9 }) } });
  expect(s).toEqual(before);
});

// 記録。手元の分と den の差分を seq で合わせる

/** seq が from から to まで（新しい順）の記録。step を付けると seq を飛ばす（den 全体の通し番号なので、人格ごとに見ると飛ぶ）。 */
const evs = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.floor((from - to) / step) + 1 }, (_, i) => ({ seq: from - i * step, at: from - i * step, kind: "den", text: `e${from - i * step}`, tags: ["den"] }));
const seqsOf = (events: { seq: number }[]) => events.map((e) => e.seq);
/** get_persona の結果。more は den の events_more（絞った結果がまだ続くか）。 */
const detailEv = (events: object[], oldest: number | null, newest: number | null, more = false) => ({
  type: "data",
  result: { payload: { ...persona("a"), events, events_more: more, events_range: { oldest, newest } } },
});
/** 当てた後の手元の記録。 */
const eventsOf = (state: State, ev: object, how: "fresh" | "newer"): any[] => apply(state, applyDetail(state, ev, how)).events;

test("詳細から記録を外し、手元の記録と den の範囲に入れる", () => {
  const s = apply(initial(), applyDetail(initial(), detailEv(evs(5, 1), 1, 5), "fresh"));
  expect(s.detail).not.toHaveProperty("events");
  expect(s.detail).not.toHaveProperty("events_range");
  expect(s.detail).not.toHaveProperty("events_more");
  expect(seqsOf(s.events)).toEqual([5, 4, 3, 2, 1]);
  expect(s.eventsRange).toEqual({ oldest: 1, newest: 5 });
});

test("差分（after）は手元の新しい側に足し、重なりは 1 つにする", () => {
  const s = { ...initial(), events: evs(10, 1) };
  const next = apply(s, applyDetail(s, detailEv(evs(12, 10), 1, 12), "newer"));
  expect(seqsOf(next.events)).toEqual(seqsOf(evs(12, 1)));
  // 何も増えていなければ、手元のまま
  expect(seqsOf(eventsOf(s, detailEv([], 1, 10), "newer"))).toEqual(seqsOf(evs(10, 1)));
});

test("差分（after）の結果がまだ続く（events_more）なら、欠けとして届いた分で置き換える。件数では見ない", () => {
  const s = { ...initial(), events: evs(300, 1) };
  expect(seqsOf(eventsOf(s, detailEv(evs(700, 601), 201, 700, true), "newer"))).toEqual(seqsOf(evs(700, 601)));
  // seq が飛んでいても、続かなければ欠けではない（間に記録はない）
  expect(seqsOf(eventsOf(s, detailEv(evs(900, 310, 10), 1, 900), "newer"))).toEqual([...seqsOf(evs(900, 310, 10)), ...seqsOf(evs(300, 1))]);
  // 100 件でも、続かなければ欠けではない
  expect(seqsOf(eventsOf(s, detailEv(evs(1300, 310, 10), 1, 1300), "newer")).length).toBe(100 + 300);
  // 届いたのが 100 件より少なくても、続くなら欠け
  expect(seqsOf(eventsOf(s, detailEv(evs(900, 310, 10), 1, 900, true), "newer"))).toEqual(seqsOf(evs(900, 310, 10)));
});

test("手元は 500 件より多くてもコンソールの中では持ち、localStorage には新しい 500 件だけ残す", () => {
  const s = { ...initial(), events: evs(500, 1) };
  const next = eventsOf(s, detailEv(evs(510, 501), 1, 510), "newer");
  expect(next.length).toBe(510);
  expect(next[0].seq).toBe(510);
  expect(next.at(-1).seq).toBe(1);
  const kept = JSON.parse(keptEvents(next));
  expect(kept.length).toBe(500);
  expect(kept[0].seq).toBe(510);
  expect(kept.at(-1).seq).toBe(11);
});

test("さかのぼり（before）は古い側に足し、件数では止めず、den の一番古い seq まで読んだら止める", () => {
  let s: State = { ...initial(), events: evs(1200, 702, 2), eventsRange: { oldest: 2, newest: 1200 } };
  expect(s.events.length).toBe(250);
  for (const before of [702, 502, 302]) {
    expect(hasOlder(s)).toBe(true);
    s = apply(s, applyOlder(s, detailEv(evs(before - 2, before - 200, 2), 2, 1200), before));
  }
  expect(s.events.length).toBe(550); // 500 件を超えても読む
  expect(hasOlder(s)).toBe(true);
  s = apply(s, applyOlder(s, detailEv(evs(100, 2, 2), 2, 1200), 102));
  expect(seqsOf(s.events)).toEqual(seqsOf(evs(1200, 2, 2)));
  expect(hasOlder(s)).toBe(false);
  // den の範囲を知らない（まだ届いていない）ときは読まない
  expect(hasOlder({ ...initial(), events: evs(300, 201), eventsRange: null })).toBe(false);
  // 呼んでいる間に手元を置き換えた（手元の一番古い seq が付けた before と違う）ときは足さない
  const replaced = { ...initial(), events: evs(700, 601) };
  expect(applyOlder(replaced, detailEv(evs(200, 101), 101, 700), 201)).toEqual({});
});

test("さかのぼりの結果は、詳細と newest を当てず、範囲は oldest だけを使う", () => {
  // 呼んでいる間に見張りで手元が 305 まで進んだ。遅れて届いた結果の newest は 300
  const s: State = { ...initial(), detail: { id: "a", state: "offline" }, events: evs(305, 201), eventsRange: { oldest: 101, newest: 305 } };
  const patch = applyOlder(s, detailEv(evs(200, 101), 106, 300));
  expect(patch).not.toHaveProperty("detail");
  expect(patch.eventsRange).toEqual({ oldest: 106, newest: 305 });
  expect(seqsOf(patch.events!)).toEqual(seqsOf(evs(305, 101)));
});

test("何も付けない取り直しは、手元の一番新しいものに続いていれば足し、続かなければ置き換える", () => {
  // キャッシュの分を描き、さかのぼって読んだ後に、本物の結果が届いた
  const s = { ...initial(), events: evs(600, 401) };
  expect(seqsOf(eventsOf(s, detailEv(evs(602, 503), 103, 602, true), "fresh"))).toEqual(seqsOf(evs(602, 401)));
  // 届いた分の古い側がまだ続き、手元の一番新しいものまで届いていなければ（間が欠けている）置き換える
  expect(seqsOf(eventsOf(s, detailEv(evs(702, 603), 203, 702, true), "fresh"))).toEqual(seqsOf(evs(702, 603)));
  // 続かなければ、seq が飛んでいても den の持つ分は全部なので、足す
  expect(seqsOf(eventsOf(s, detailEv(evs(900, 610, 10), 610, 900), "fresh"))).toEqual([...seqsOf(evs(900, 610, 10)), ...seqsOf(evs(600, 401))]);
  // 手元より新しくない結果（den が手元の記録をもう持っていない）は置き換える
  expect(seqsOf(eventsOf(s, detailEv(evs(5, 1), 1, 5), "fresh"))).toEqual([5, 4, 3, 2, 1]);
  expect(eventsOf(s, detailEv([], null, null), "fresh")).toEqual([]);
});

test("den の一番新しい seq が手元より小さいか、一番古い seq が手元の一番新しい seq より大きければ、den が手元の記録をもう持っていないとみなす", () => {
  const s = { ...initial(), events: evs(300, 201) };
  // den の一番新しい seq が手元の一番新しい seq より小さい
  expect(stale(s, detailEv(evs(5, 1), 1, 5))).toBe(true);
  expect(stale(s, detailEv([], null, null))).toBe(true);
  // den の一番古い seq が手元の一番新しい seq より大きい
  expect(stale(s, detailEv(evs(310, 301), 301, 310))).toBe(true);
  expect(stale(s, detailEv([], 1, 300))).toBe(false);
  expect(stale(s, detailEv(evs(301, 301), 1, 301))).toBe(false);
  expect(stale(s, detailEv(evs(310, 301), 300, 310))).toBe(false);
  // 手元が空、範囲がない、失敗は比べない
  expect(stale(initial(), detailEv(evs(5, 1), 1, 5))).toBe(false);
  expect(stale(s, { type: "data", result: { payload: persona("a") } })).toBe(false);
  expect(stale(s, { type: "error", error: {} })).toBe(false);
});

test("保存した記録を読むときは、使えない行を捨てて新しい順に揃える", () => {
  const saved = [...evs(2, 1).reverse(), { seq: "x", at: 1, kind: "den", text: "bad" }, null];
  expect(seqsOf(loadEvents(JSON.stringify(saved))!)).toEqual([2, 1]);
  expect(loadEvents("null")).toBeUndefined();
  expect(loadEvents(JSON.stringify(evs(600, 1)))!.length).toBe(500);
});

/* ---------- 会話とログの流れ ---------- */

const MIN = 60_000;
const msg = (id: number, at: number, rev = id, extra: State = {}) => ({ id, rev, at, direction: "received", peer: "b", peer_name: "b", digest: `m${id}`, ...extra });
const ev =(seq: number, at: number) => ({ seq, at, kind: "den", text: `e${seq}`, tags: ["den"] });
/** 流れを「段」「段:相手」「m<id>」「e<seq>」の並びにする。 */
const kinds = (items: State[]) => items.map((it) => (it.kind === "sep" ? (it.m ? `段:${it.m.peer ?? it.m.peer_name}` : "段") : it.kind === "msg" ? `m${it.m.id}` : `e${it.e.seq}`));

/** メッセージの記録（全体の talk）と、それを指す事実の記録。 */
const talkEv = (seq: number, at: number, extra: State = {}) => ({ seq, at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", from_persona: "b", to_persona: "a", body: `本文 ${seq}`, ...extra });
const factEv = (seq: number, at: number, message: number, extra: State = {}) => ({ seq, at, kind: "talk", text: "b にメッセージ", tags: ["talk"], direction: "sent", peer: "b", message, ...extra });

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
  // 読み直した記録のフィールドを当てる。メッセージの記録の要約は、読み直した値がなければ外す
  const fresh = patchFields(local, [talkEv(5, 1), { ...ev(3, 1), title: "題" }])!;
  expect(fresh[0]).not.toHaveProperty("digest");
  expect(fresh[1]).toMatchObject({ title: "題" });
  expect(patchFields(local, [talkEv(2, 1)])).toBeNull();
  // 読む前の書き換えのリビジョンを付けると、メッセージの記録の edit_rev をそこまで進め（押したフラグの上書きを外す）、ほかの記録には付けない
  const withRev = patchFields(local, [talkEv(5, 1), talkEv(2, 1), { ...ev(3, 1), title: "題" }], 7)!;
  expect(withRev[0]).toMatchObject({ seq: 5, edit_rev: 7 });
  expect(withRev[1]).not.toHaveProperty("edit_rev");
  expect(withRev[2]).toMatchObject({ seq: 2, edit_rev: 7 });
  expect(settleFlags({ 5: { flagged_at: 1, rev: 6 }, 2: { flagged_at: 1, rev: 8 } }, withRev)).toEqual({ 2: { flagged_at: 1, rev: 8 } });
  // 新しいリビジョンは戻さない
  expect(patchFields([{ ...local[0], edit_rev: 9 }], [local[0]], 7)).toBeNull();
});

test("流れは古い順。段は先頭・相手が変わったとき・前の項目から 1 時間以上あいたときに出し、記録をはさんでも同じ相手なら続ける", () => {
  const H = 60 * MIN;
  const events = [ev(4, 3 * H + 40 * MIN), ev(3, 3 * H), ev(2, 30 * MIN), ev(1, 10 * MIN)]; // 新しい順
  const messages = [
    msg(1, 0),
    msg(2, 20 * MIN),
    msg(3, 40 * MIN, 3, { peer: null, peer_name: "外" }),
    msg(4, 50 * MIN, 4, { peer: null, peer_name: "外" }),
    msg(5, 3 * H + 30 * MIN, 5, { peer: null, peer_name: "外" }),
    msg(6, 3 * H + 50 * MIN, 6, { peer: null, peer_name: "外" }),
  ];
  expect(kinds(buildStream(events, messages))).toEqual([
    "段:b", "m1", "e1", "m2", "e2", // 記録をはさんでも同じ相手で 1 時間以内なら続ける
    "段:外", "m3", "m4", // 相手が変わった
    "段", "e3", // 1 時間以上あいて、次が記録なら時刻だけ
    "段:外", "m5", "e4", "m6", // 時刻だけの段の後は、同じ相手でも相手の段を出す
  ]);
  // 先頭が記録なら時刻だけの段
  expect(kinds(buildStream([ev(1, 0)], [msg(1, MIN)]))).toEqual(["段", "e1", "段:b", "m1"]);
  // 同じ時刻なら記録を先に置く
  expect(kinds(buildStream([ev(1, 0)], [msg(1, 0)]))).toEqual(["段", "e1", "段:b", "m1"]);
  // since より古い会話は出さない
  expect(kinds(buildStream([ev(1, 30 * MIN)], [msg(1, 0), msg(2, 40 * MIN)], { since: 30 * MIN }))).toEqual(["段", "e1", "段:b", "m2"]);
  // 段の key は次の項目に結び付く
  expect(buildStream([], [msg(1, 0)]).map((it: State) => it.key)).toEqual(["sm1", "m1"]);
});

test("流れは、絞り込みの前の並びで隣り合う同じ記録（ルール・種類・文・リンク先・タグが同じ）を段の中で 1 行にまとめ、一番新しい記録と seq の並びと数を持つ", () => {
  const H = 60 * MIN;
  const run = (seq: number, at: number, extra: State = {}) => ({ seq, at, kind: "command", rule: "docker-compose", text: "docker compose を実行", tags: ["docker"], ...extra });
  const row = (items: State[]) => items.map((it) => (it.kind === "ev" ? `e${it.e.seq}${it.n ? `x${it.n}` : ""}` : it.kind === "msg" ? `m${it.m.id}` : `段@${it.at}`));
  // 続く 3 件は 1 行。key は一番古い記録、記録と段の時刻は一番新しいもの
  const got = buildStream([run(3, 3 * MIN), run(2, 2 * MIN), run(1, MIN)], []);
  expect(row(got)).toEqual([`段@${3 * MIN}`, "e3x3"]);
  expect(got.map((it: State) => it.key)).toEqual(["se1", "e1"]);
  expect(got[1].seqs).toEqual([1, 2, 3]);
  // 文・ルール・種類・リンク先・タグのどれかが違う記録はまとめない
  expect(row(buildStream([run(3, 3 * MIN, { text: "docker compose up" }), run(2, 2 * MIN), run(1, MIN)], []))).toEqual([`段@${2 * MIN}`, "e2x2", "e3"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: "docker-run" }), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { kind: "den" }), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, kind: "den" }), run(1, MIN, { rule: undefined })], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, kind: "docker-compose" }), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { url: "https://example.com/?q=b" }), run(1, MIN, { url: "https://example.com/?q=a" })], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { tags: ["docker", "alert"] }), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  // ルールのない記録どうしは、種類・文・リンク先・タグが同じならまとめる
  expect(row(buildStream([run(2, 2 * MIN, { rule: undefined, url: "https://example.com/" }), run(1, MIN, { rule: undefined, url: "https://example.com/" })], []))).toEqual([`段@${2 * MIN}`, "e2x2"]);
  // 間に別の記録か会話があればまとめない
  expect(row(buildStream([run(3, 3 * MIN), ev(2, 2 * MIN), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [msg(1, 2 * MIN)]))).toEqual([`段@${MIN}`, "e1", `段@${2 * MIN}`, "m1", "e3"]);
  // 続きは絞り込みの前の並び（all）で決める。絞り込みで隠した記録か会話をはさんだ記録はまとめない
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [], { all: { events: [run(3, 3 * MIN), ev(2, 2 * MIN), run(1, MIN)], messages: [] } }))).toEqual([`段@${MIN}`, "e1", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(1, MIN)], [], { all: { events: [run(3, 3 * MIN), run(1, MIN)], messages: [msg(1, 2 * MIN)] } }))).toEqual([`段@${MIN}`, "e1", "e3"]);
  expect(row(buildStream([run(3, 3 * MIN), run(2, 2 * MIN)], [], { all: { events: [run(3, 3 * MIN), run(2, 2 * MIN), ev(1, MIN)], messages: [] } }))).toEqual([`段@${3 * MIN}`, "e3x2"]);
  // 段をはさむ（1 時間以上あいた）ときはまとめない
  expect(row(buildStream([run(2, 2 * H), run(1, 0)], []))).toEqual(["段@0", "e1", `段@${2 * H}`, "e2"]);
  // 段の途中からまとめた行は、段の時刻を変えない
  expect(row(buildStream([run(3, 3 * MIN), run(2, 2 * MIN), ev(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e3x2"]);
  // サブエージェント（agent）が違えば、人格とサブエージェントの同じ操作もまとめない。同じサブエージェントならまとめる（#811）
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN, { agent: "a2" })], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
  expect(row(buildStream([run(2, 2 * MIN, { agent: "a1" }), run(1, MIN, { agent: "a1" })], []))).toEqual([`段@${2 * MIN}`, "e2x2"]);
  // サブエージェントの結果の要約の記録は、同じサブエージェントでもまとめない
  const back = (seq: number, at: number) => run(seq, at, { kind: "tool", rule: undefined, text: "サブエージェントが返した", tags: ["claude"], agent: "a1", summary: `要約 ${seq}` });
  expect(row(buildStream([back(2, 2 * MIN), back(1, MIN)], []))).toEqual([`段@${MIN}`, "e1", "e2"]);
});

test("質問のカードは聞いた時刻に置き、質問した人格の段に入れる。直前の段の相手が違えば段を出し、同じ記録の続きを切る", () => {
  const q = (num: number, at: number, persona = "a") => ({ id: `#q${num}`, persona, asked_at: at, text: `q${num}`, choices: [], state: "waiting" });
  const row = (items: State[]) => items.map((it) =>
    it.kind === "sep" ? (it.q ? `段:${it.q.persona}` : it.m ? `段:${it.m.peer}` : "段") : it.kind === "q" ? it.key : it.kind === "msg" ? `m${it.m.id}` : `e${it.e.seq}${it.n ? `x${it.n}` : ""}`);
  // 会話の後（受けた・送った）でも、相手が質問した人格と違えば質問した人格の段を出す。次の会話は相手の段を出し直す
  expect(row(buildStream([], [msg(1, 0), msg(2, 2 * MIN)], { questions: [q(12, MIN)] }))).toEqual(["段:b", "m1", "段:a", "q12", "段:b", "m2"]);
  expect(row(buildStream([], [msg(1, 0, 1, { direction: "sent" })], { questions: [q(12, MIN)] }))).toEqual(["段:b", "m1", "段:a", "q12"]);
  // 記録の時刻だけの段の後も段を出す。同じ人格のカードが記録をはさんで続けば、段は 1 つ
  expect(row(buildStream([ev(2, 3 * MIN), ev(1, 0)], [], { questions: [q(12, MIN), q(13, 4 * MIN)] }))).toEqual(["段", "e1", "段:a", "q12", "e2", "q13"]);
  // 同じ時刻なら記録、会話、カードの順
  expect(row(buildStream([ev(1, 0)], [msg(1, 0)], { questions: [q(12, 0)] }))).toEqual(["段", "e1", "段:b", "m1", "段:a", "q12"]);
  // カードをはさんだ同じ記録はまとめない
  const run = (seq: number, at: number) => ({ seq, at, kind: "command", rule: "docker-compose", text: "docker compose を実行", tags: ["docker"] });
  expect(row(buildStream([run(3, 3 * MIN), run(2, 2 * MIN), run(1, MIN)], [], { questions: [q(12, 2.5 * MIN)] }))).toEqual(["段", "e2x2", "段:a", "q12", "e3"]);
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

test("streamFloor は、den の一番古い記録より新しい所までしか持っていなければ、手元の一番古い記録の時刻。一番古い記録まで持っていれば null", () => {
  const events = [{ seq: 9, at: 900, text: "b" }, { seq: 5, at: 500, text: "a" }];
  expect(streamFloor(events, { oldest: 2, newest: 9 })).toBe(500);
  expect(streamFloor(events, { oldest: 5, newest: 9 })).toBeNull();
  expect(streamFloor([], { oldest: 2, newest: 9 })).toBeNull();
  expect(streamFloor(events, null)).toBeNull();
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
