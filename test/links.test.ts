// 記録を issue に結ぶ（src/transcript/links.ts）。手がかりは URL・ブランチ名の末尾の番号・本文と要約と質問の文の #番号
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Events } from "../src/state/events.ts";
import { branchRef, eventRefs, type LinkContext, linkIssues, textRefs } from "../src/transcript/links.ts";

/** o/den の人格。PR #85 は #7 を、PR #90 は #7 と #8 を、PR #91 は何も閉じない。 */
const context: LinkContext = {
  home: "o/den",
  name: (repo) => (repo.toLowerCase() === "o/den" ? "o/den" : repo),
  closes: (repo, number) => {
    if (repo.toLowerCase() !== "o/den") return null;
    if (number === 85) return [{ repo: "o/den", number: 7 }];
    if (number === 90) return [{ repo: "o/den", number: 8 }, { repo: "o/den", number: 7 }];
    if (number === 91) return [];
    return null;
  },
};
const link = (event: Parameters<typeof eventRefs>[0], ctx = context) => linkIssues(eventRefs(event), ctx);

test("GitHub の操作と PR の記録の URL: issue はその issue に、PR は本文の Closes の issue に結ぶ", () => {
  expect(link({ url: "https://github.com/o/den/issues/12" })).toEqual(["o/den#12"]);
  expect(link({ url: "https://github.com/O/Den/issues/12#issuecomment-1" })).toEqual(["o/den#12"]);
  expect(link({ url: "https://github.com/o/den/pull/85" })).toEqual(["o/den#7"]);
  expect(link({ url: "https://github.com/o/den/pull/85/files" })).toEqual(["o/den#7"]);
  // ほかのリポジトリの issue はそのリポジトリに
  expect(link({ url: "https://github.com/x/y/issues/3" })).toEqual(["x/y#3"]);
  // 持っていない PR と、何も閉じない PR はどこにも結ばない
  expect(link({ url: "https://github.com/o/den/pull/99" })).toEqual([]);
  expect(link({ url: "https://github.com/o/den/pull/91" })).toEqual([]);
});

test("キューに入れた PR（own）は、閉じる issue に加えて PR 自身にも結ぶ。持っていない PR も、PR #n の文も（#723）", () => {
  const own: LinkContext = { ...context, own: (repo, number) => repo.toLowerCase() === "o/den" && (number === 85 || number === 91 || number === 99) };
  expect(link({ url: "https://github.com/o/den/pull/85" }, own)).toEqual(["o/den#7", "o/den#85"]);
  expect(link({ url: "https://github.com/o/den/pull/91" }, own)).toEqual(["o/den#91"]);
  expect(link({ url: "https://github.com/o/den/pull/99" }, own)).toEqual(["o/den#99"]);
  expect(link({ body: "PR #91 を出した" }, own)).toEqual(["o/den#91"]);
  // own でない PR はこれまでどおり
  expect(link({ url: "https://github.com/o/den/pull/90" }, own)).toEqual(["o/den#7", "o/den#8"]);
});

test("ブランチ名の末尾の番号: 人格のリポジトリの issue に結ぶ", () => {
  expect(link({ branch: "polar/618" })).toEqual(["o/den#618"]);
  expect(link({ branch: "fix/143" })).toEqual(["o/den#143"]);
  // 最後の `/` の後が数字だけのものだけ。番号で終わらないブランチ、`-` の後の番号は取らない
  for (const branch of ["main", "polar/618-wip", "v2", "release1.2", "polar/0", "renovate/node-22", "fix-143", "143"]) expect(branchRef(branch)).toBeNull();
  // 人格のリポジトリが分からなければ結ばない
  expect(link({ branch: "polar/618" }, { ...context, home: null })).toEqual([]);
});

test("メッセージの本文・要約と質問の文の #番号: リポジトリのない番号は人格のリポジトリ、PR の番号は閉じる issue に結ぶ", () => {
  expect(link({ body: "#12 を見てください" })).toEqual(["o/den#12"]);
  expect(link({ summary: "PR#85 を出した" })).toEqual(["o/den#7"]);
  expect(link({ body: "x/y#4 と https://github.com/x/z/issues/5 を見て" })).toEqual(["x/y#4", "x/z#5"]);
  expect(link({ body: "#623の続き。#570-a は直した" })).toEqual(["o/den#570", "o/den#623"]);
  // `&#1`・`a/#1`・`##1`・`#q12`・URL の後ろの `#…` は取らない
  expect(link({ body: "&#1 a/#1 ##1 #q12 https://github.com/x/z/issues/5#7" })).toEqual(["x/z#5"]);
  // パスの途中から owner/repo# として取得しない
  expect(textRefs("a/src/links.ts#12 を見て").filter((ref) => ref.repo !== null)).toEqual([]);
  // 質問の文
  expect(linkIssues(textRefs("#12 と #13 のどちらから進めますか"), context)).toEqual(["o/den#12", "o/den#13"]);
});

test("見つかった issue すべてに結ぶ（2 つの issue）。同じ issue は 1 つにまとめ、リポジトリと番号の順に並べる", () => {
  expect(link({ branch: "polar/618", body: "#623 の件" })).toEqual(["o/den#618", "o/den#623"]);
  expect(link({ url: "https://github.com/o/den/pull/90" })).toEqual(["o/den#7", "o/den#8"]);
  expect(link({ url: "https://github.com/o/den/issues/7", branch: "fix/7", body: "#7 と PR #85" })).toEqual(["o/den#7"]);
});

test("手がかりがなければ、どこにも結ばない", () => {
  expect(link({})).toEqual([]);
  expect(link({ url: "https://claude.ai/code/session_x", branch: "main", body: "おつかれさまです", summary: "報告" })).toEqual([]);
});

test("記録を足すと手がかりを den.db に控え、消すと手がかりも消す。番号で、そのリポジトリかリポジトリのない手がかりの人格の記録を引く", () => {
  const events = new Events(":memory:");
  const a = events.add("den", { at: 1, kind: "talk", text: "送った", tags: ["talk"], body: "#12 と x/y#3", branch: "polar/618" });
  const b = events.add("den--w", { at: 2, kind: "github", text: "PR", tags: ["github"], url: "https://github.com/o/den/pull/85" });
  events.add("other", { at: 3, kind: "talk", text: "送った", tags: ["talk"], body: "#12" });
  expect(events.refsOf([a.seq, b.seq])).toEqual(
    new Map([
      [a.seq, [{ persona: "den", repo: null, number: 618, pull: false }, { persona: "den", repo: null, number: 12, pull: false }, { persona: "den", repo: "x/y", number: 3, pull: false }]],
      [b.seq, [{ persona: "den--w", repo: "o/den", number: 85, pull: true }]],
    ]),
  );
  const seqs = (rows: Array<{ event: { seq: number } }>) => rows.map(({ event }) => event.seq);
  // 人格 other は o/den の人格でないので、リポジトリのない #12 は引かない
  expect(seqs(events.referring("o/den", [12, 85], ["den", "den--w"], 10))).toEqual([b.seq, a.seq]);
  expect(seqs(events.referring("X/Y", [3], [], 10))).toEqual([a.seq]);
  expect(events.across(["den", "den--w"], undefined, 1)).toMatchObject({ events: [{ persona: "den--w", event: { seq: b.seq } }], more: true });
  expect(events.across(["den", "den--w"], b.seq, 5)).toMatchObject({ events: [{ persona: "den", event: { seq: a.seq } }], more: false });
  expect(events.prune(2)).toBe(1);
  expect(events.refsOf([a.seq]).size).toBe(0);
  expect(seqs(events.referring("o/den", [12, 85], ["den", "den--w"], 10))).toEqual([b.seq]);
  events.close();
});

test("手がかりの表のない den.db を開いたら、もうある記録の手がかりを取得する", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-links-"));
  try {
    const path = join(dir, "den.db");
    const before = new Events(path);
    const seq = before.add("den", { at: 1, kind: "den", text: "#7 を対応中にした", tags: ["den"], url: "https://github.com/o/den/issues/7" }).seq;
    before.close();
    // 手がかりの表を作る前の den.db
    const raw = new Database(path);
    raw.exec("DROP TABLE event_refs; DROP TABLE event_refs_state");
    raw.close();
    const after = new Events(path);
    expect(after.refsOf([seq])).toEqual(new Map([[seq, [{ persona: "den", repo: "o/den", number: 7, pull: false }]]]));
    expect(after.refsUpto()).toBe(seq);
    after.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("取得し終えた位置を den.db に残し、開くたびに続きから取得する。手がかりを書かずに足した記録も、途中で止まった続きも漏らさず、重ねない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-links-"));
  try {
    const path = join(dir, "den.db");
    const first = new Events(path);
    const a = first.add("den", { at: 1, kind: "talk", text: "送った", tags: ["talk"], body: "#1" }).seq;
    first.close();
    // 手がかりも位置も書かずに記録を足した
    const raw = new Database(path);
    const b = (raw.query("INSERT INTO events (persona, at, kind, text, tags, body) VALUES ('den', 2, 'talk', '送った', '[]', '#2') RETURNING seq").get() as { seq: number }).seq;
    const c = (raw.query("INSERT INTO events (persona, at, kind, text, tags, body) VALUES ('den', 3, 'talk', '送った', '[]', '#3') RETURNING seq").get() as { seq: number }).seq;
    // 取得し直しが b まで進んだところで止まり、c の途中の手がかりが残っていた
    raw.exec(`INSERT INTO event_refs (seq, persona, repo, number, pull) VALUES (${b}, 'den', NULL, 2, 0)`);
    raw.exec(`UPDATE event_refs_state SET upto = ${b}`);
    raw.exec(`INSERT INTO event_refs (seq, persona, repo, number, pull) VALUES (${c}, 'den', NULL, 3, 0)`);
    raw.close();
    const second = new Events(path);
    const numbers = (events: Events) => [...events.refsOf([a, b, c]).entries()].map(([seq, refs]) => [seq, refs.map((ref) => ref.number)]);
    expect(numbers(second)).toEqual([
      [a, [1]],
      [b, [2]],
      [c, [3]],
    ]);
    expect(second.refsUpto()).toBe(c);
    second.close();
    // 開き直しても重ねない
    const third = new Events(path);
    expect(numbers(third)).toEqual([
      [a, [1]],
      [b, [2]],
      [c, [3]],
    ]);
    third.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("across は人格どうしのメッセージを、送り主か宛先が並べる人格のメッセージの記録で 1 通 1 件にし、事実の記録は出さない", () => {
  const events = new Events(":memory:");
  const talk = (persona: string, direction: string, hash: string, peer: string | undefined) =>
    events.add(persona, { at: 1, kind: "talk", text: "x", tags: ["talk"], direction, msg_hash: hash, body: hash, ...(peer ? { peer } : {}) }).message!;
  const sent = talk("den", "sent", "h1", "den--w");
  expect(talk("den--w", "received", "h1", "den")).toBe(sent);
  const outside = talk("den--w", "received", "h2", undefined);
  // 別の二人（other から den--x）の同じ文は、別のメッセージ
  const other = talk("other", "sent", "h1", "den--x");
  expect(talk("den--x", "received", "h1", "other")).toBe(other);
  const seqs = (personas: string[]) => events.across(personas, undefined, 10).events.map(({ event }) => event.seq);
  expect(seqs(["den", "den--w"])).toEqual([outside, sent]);
  expect(seqs(["den", "den--x"])).toEqual([other, sent]);
  expect(seqs(["den", "den--w", "other", "den--x"])).toEqual([other, outside, sent]);
  // 送り主がいなくても、宛先がいれば出す
  expect(seqs(["den--w"])).toEqual([outside, sent]);
  expect(events.across(["den"], undefined, 10).events).toEqual([{ persona: null, repo: null, event: expect.objectContaining({ seq: sent, scope: "den", from_persona: "den", to_persona: "den--w" }) }]);
  events.close();
});

test("メッセージの記録の手がかりは、本文の番号を送り主と宛先の人格のものとし、事実の記録のブランチ名も入れる", () => {
  const events = new Events(":memory:");
  const sent = events.add("den", { at: 1, kind: "talk", text: "x", tags: ["talk"], direction: "sent", peer: "den--w", msg_hash: "h", body: "#12 の件", branch: "polar/7" });
  events.add("den--w", { at: 2, kind: "talk", text: "x", tags: ["talk"], direction: "received", peer: "den", msg_hash: "h", body: "#12 の件", branch: "polar/9" });
  const message = sent.message!;
  const refs = events.refsOf([message]).get(message)!;
  expect(refs).toEqual(
    expect.arrayContaining([
      { persona: "den", repo: null, number: 12, pull: false },
      { persona: "den--w", repo: null, number: 12, pull: false },
      { persona: "den", repo: null, number: 7, pull: false },
      { persona: "den--w", repo: null, number: 9, pull: false },
    ]),
  );
  // 番号で引くと、事実の記録でなくメッセージの記録を返す
  const seqs = (numbers: number[]) => events.referring("o/den", numbers, ["den", "den--w"], 10).map(({ event }) => event.seq);
  expect(seqs([7])).toEqual([message]);
  expect(seqs([9])).toEqual([message]);
  expect(seqs([12])).toEqual([message]);
  events.close();
});
