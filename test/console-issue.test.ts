// 新しいコンソール（console/）のイシューの画面の決め方。指摘を読む issue の番号と、指摘のリビジョンの鍵。
import { expect, test } from "bun:test";
import type { Daemon, Work } from "../console/den.ts";
import { findingsIssueOf, findingsRev, issueOfPull } from "../console/issue-data.ts";
import { contentsOf, findingsIssues, issueRounds, logNumber, overOf, overWork, pullRounds } from "../console/issue-model.ts";

test("PR の指摘は、同じリポジトリの最初の閉じる issue で引き、なければ PR の番号で引く", () => {
  const full = "cognitom/Shop";
  expect(issueOfPull({ closes: [{ repo: "other/repo", number: 3 }, { repo: "cognitom/shop", number: 55 }, { repo: "cognitom/shop", number: 56 }] }, full)).toBe(55);
  // repo のない参照は数えない（den と同じ）
  expect(issueOfPull({ closes: [{ number: 55 }] }, full)).toBeNull();
  expect(issueOfPull({ closes: undefined }, full)).toBeNull();
  expect(findingsIssueOf({ number: 98, closes: [{ repo: "cognitom/shop", number: 55 }] }, full)).toBe(55);
  expect(findingsIssueOf({ number: 97, closes: [] }, full)).toBe(97);
});

const work = (over: Partial<Work> = {}): Work =>
  ({
    repo: "shop",
    repo_full: "cognitom/shop",
    work_rev: 5,
    issues: [
      { number: 55, title: "割引", url: "https://github.com/cognitom/shop/issues/55", updated_at: 1, owner: { id: "p1", name: "shop/調査担当" } },
      { number: 60, title: "在庫", url: null, updated_at: 1, later: true },
      { number: 61, title: "外", url: null, updated_at: 1, external: true },
    ],
    pulls: [
      { number: 98, title: "割引を反映", state: "open", url: null, updated_at: 10, closes: [{ repo: "cognitom/shop", number: 55 }] },
      { number: 97, title: "前の版", state: "open", url: null, updated_at: 20, closes: [{ repo: "cognitom/shop", number: 55 }] },
    ],
    ...over,
  }) as unknown as Work;
const none = { closed: null, log: null, body: null };

test("選んだ issue の中身: 閉じる PR を最後に更新した順に並べ、選んだ PR（なければ先頭）を PR の列に出す", () => {
  const c = contentsOf(work(), 55, null, none);
  expect(c.pull).toBe(false);
  expect(c.prs.map((p) => p.number)).toEqual([97, 98]);
  expect(c.shown?.number).toBe(97);
  expect(contentsOf(work(), 55, 98, none).shown?.number).toBe(98);
  expect(c.part).toMatchObject({ issue: 55, kind: "issue", owner: { id: "p1", name: "shop/調査担当" }, closed_at: null });
  // PR を選んだら、PR の列だけ
  const p = contentsOf(work(), 98, null, none);
  expect(p.pull).toBe(true);
  expect(p.shown?.number).toBe(98);
  // どの一覧にもない番号は、本文で PR と分かったら PR にする
  const o = contentsOf(work(), 70, null, { ...none, body: { kind: "pull", state: "merged", title: "外の PR", url: "u" } as never });
  expect(o).toMatchObject({ pull: true, known: true });
  expect(o.part.pull_state).toBe("merged");
  expect(contentsOf(work(), 71, null, none).known).toBe(false);
  expect(logNumber(work(), 98)).toBe(55);
  expect(logNumber(work(), 60)).toBe(60);
});

test("指摘: イシューの列は PR の列に出さない回、PR の列はその PR の回。同じ回は 1 つにする", () => {
  const c = contentsOf(work(), 55, 98, none);
  const r = (round: number, at: number, pr: number | null) => ({ round, at, pr, findings: [] });
  const of = (issue: number) => (issue === 55 ? { rounds: [r(3, 30, 98), r(2, 20, 97), r(1, 10, null)], failed: false } : null);
  expect(issueRounds(c, of, "cognitom/shop").rounds.map((x) => x.key)).toEqual(["r55:2", "r55:1"]);
  expect(pullRounds(c, c.shown!, of, "cognitom/shop").rounds.map((x) => x.key)).toEqual(["r55:3"]);
  expect(findingsIssues(c, "cognitom/shop")).toEqual([55]);
});

test("押した値: list_work のリビジョンが返ったリビジョンに追いつくまで当て、追いついたら list_work の値に戻す", () => {
  const over = { 55: { later: true, rev: 6 }, 61: { later: false, rev: null, accepted: true }, 60: { later: false, rev: 5, owner: { id: "p1", name: "shop" } } };
  const w = overWork(work(), over);
  expect(w.issues.find((i) => i.number === 55)?.later).toBe(true);
  expect(w.issues.find((i) => i.number === 61)?.external).toBe(false);
  // rev 5 は届いている
  expect(w.issues.find((i) => i.number === 60)?.later).toBe(true);
  expect(overOf(over, work({ work_rev: 6 }), 55)).toBeNull();
  // 停止した issue は、オーナーも対応中も外す
  const held = work();
  held.issues = held.issues.map((i) => (i.number === 55 ? { ...i, owner: { id: "p1", name: "shop" }, position: 1, working: [{ id: "p1", name: "shop", at: 1 }] } : i));
  expect(overWork(held, { 55: { later: false, rev: null, owner: null } }).issues.find((i) => i.number === 55)).toMatchObject({ owner: null, position: null, working: [] });
  // PR にも受け持ちを当てる
  expect(overWork(work(), { 98: { later: false, rev: null, owner: { id: "p1", name: "shop" } } }).pulls.find((p) => p.number === 98)).toMatchObject({ owner: { id: "p1" }, position: null });
  // 当てるものがなければそのまま
  const base = work();
  expect(overWork(base, {})).toBe(base);
});

test("指摘のリビジョンの鍵は、den の起動した時刻とリポジトリのリビジョン。指摘を持たない den では null", () => {
  expect(findingsRev({ started_at: 10, findings_rev: { shop: 3 } } as Daemon, "shop")).toBe("10:3");
  expect(findingsRev({ started_at: 10, findings_rev: {} } as Daemon, "shop")).toBe("10:0");
  expect(findingsRev({ started_at: 10 } as Daemon, "shop")).toBeNull();
  expect(findingsRev(null, "shop")).toBeNull();
});
