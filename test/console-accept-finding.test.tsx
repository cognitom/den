// 見送りの指摘を、行の長押しのメニューから採用か別イシューに替える（#1416・#1443。console/IssueColumn.tsx の FindingRow）を、ヘッドレス DOM（happy-dom）で確かめる。
// 見た目は撮影（test/panel/shots-panel2-home.mjs の home-accept・home-split）が撮る。
// 場面は撮影と同じ repoIssueScene。PR が open な #55（PR #98）の指摘を見送りに替えて開き、メニューが「採用に替える」「別イシューに」の順で、選ぶと accept_finding を送り、
// 替えた後は行の印・バッジ・理由が「採用」に替わり、もう長押しでは開かないこと、その後に人格が見送りに戻したら見送りを出すことを確かめる。
// 「完了」の #49 のマージした PR #94 の見送りの指摘（#94-a）は、メニューが「別イシューに」だけで、選ぶと split_finding を送り、分けた先が入るまで理由を出し、入ったら分けた先を出すことを確かめる。
// マウスの長押しで開いたら行の地を外すこと、見送りでない指摘（#55 の指摘）は長押しで開かないことも確かめる。
import { $, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { expect, test } from "bun:test";
import { repoIssueScene } from "./panel/scenes.mjs";

useConsoleDom();

declare global {
  interface Window {
    __calls: { tool: string; input: Record<string, unknown> }[];
    __setFinding: (ref: string, patch: object) => void;
  }
}

const scope = repoIssueScene.scope as string;
const open = (n: number) => openConsole({ path: `/r/${scope}?view=issues&issue=${n}`, scene: repoIssueScene });
const rowOf = (ref: string) => document.querySelector<HTMLElement>(`li[data-ref="${ref}"]`);
/** 右クリックで開く（長押しと同じメニュー）。 */
const contextMenu = async (el: Element) => {
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  await settle();
};
/** 開いた指摘のメニューの項目（ほかに描いてある設定のメニューなどは除く）。 */
const menuItems = () => [...document.querySelectorAll<HTMLElement>("[role=menu][aria-label=見送りの指摘] [role=menuitem]")];
const menuItem = (label: string) => () => menuItems().find((el) => el.textContent?.includes(label)) ?? null;
const rowIn = (ref: string, state: string) => () => (rowOf(ref)?.querySelector(`[data-state=${state}][role=img]`) ? rowOf(ref) : null);

test("PR が open な見送りの指摘の行は、長押しのメニューで「採用に替える」「別イシューに」を開き、採用を選ぶと accept_finding を送って、行を採用の形にする", async () => {
  await open(55);
  await until(() => rowOf("#55-a"), "#55-a の行が出ない");
  window.__setFinding("#55-a", { state: "declined", reason: "今回の範囲の外", updated_at: Date.now() - 60_000 });
  const target = (await until(() => rowOf("#55-a")?.querySelector<HTMLElement>("[aria-haspopup=menu]"), "見送りにした #55-a の行が長押しで開けない"))!;
  await contextMenu(target);
  await until(menuItem("採用に替える"), "「採用に替える」のメニューが開かない");
  expect(target.hasAttribute("data-open")).toBe(true);
  expect(menuItems().map((el) => el.textContent)).toEqual(["採用に替える", "別イシューに"]);
  await press(menuItem("採用に替える")()!);
  await until(() => window.__calls.some((c) => c.tool === "accept_finding"), "accept_finding を送らない");
  expect(window.__calls.filter((c) => c.tool === "accept_finding").map((c) => c.input)).toEqual([{ repo: scope, finding: "#55-a" }]);
  const done = (await until(rowIn("#55-a", "accepted"), "行の印が採用に替わらない"))!;
  expect(done.textContent).toContain("採用");
  expect(done.textContent).not.toContain("見送り:");
  expect(done.textContent).toMatch(/見送りから採用に替えました。\S+ \S+ に知らせました/);
  // 採用に替えた行は、もう長押しでは開かない
  expect(done.querySelector("[aria-haspopup=menu]")).toBeNull();
  // 替えた後に人格が見送りに戻したら（替えた時より後に変わった指摘）、読み直した見送りを出す
  window.__setFinding("#55-a", { state: "declined", reason: "やはり見送る", updated_at: Date.now() + 60_000 });
  const back = (await until(rowIn("#55-a", "declined"), "見送りに戻した指摘を出さない"))!;
  expect(back.textContent).toContain("見送り: やはり見送る");
});

test("マージした PR の見送りの指摘の行は、長押しのメニューが「別イシューに」だけ。選ぶと split_finding を送り、分けた先が入るまで知らせた人格を、入ったら分けた先を出す", async () => {
  await open(49);
  const target = (await until(() => rowOf("#94-a")?.querySelector<HTMLElement>("[aria-haspopup=menu]"), "#94-a の行が出ない"))!;
  expect(rowOf("#94-a")!.querySelector("[data-state=declined][role=img]")).not.toBeNull();
  await contextMenu(target);
  await until(menuItem("別イシューに"), "「別イシューに」のメニューが開かない");
  expect(menuItems().map((el) => el.textContent)).toEqual(["別イシューに"]);
  await press(menuItem("別イシューに")()!);
  await until(() => window.__calls.some((c) => c.tool === "split_finding"), "split_finding を送らない");
  expect(window.__calls.filter((c) => c.tool === "split_finding" || c.tool === "accept_finding").map((c) => [c.tool, c.input])).toEqual([["split_finding", { repo: scope, finding: "#94-a" }]]);
  const done = (await until(rowIn("#94-a", "split"), "行の印が別イシューに替わらない"))!;
  expect(done.querySelector("span[data-state=split]:not([role=img])")?.textContent).toBe("別イシューに");
  expect(done.textContent).toMatch(/見送りから別イシューに替えました。\S+ \S+ に知らせました/);
  expect(done.textContent).not.toContain("分けた先:");
  expect(done.querySelector("[aria-haspopup=menu]")).toBeNull();
  // 人格が issue を立てて分けた先を入れたら、分けた先を出す
  window.__setFinding("#94-a", { state: "split", reason: null, split_to: "#120", updated_at: Date.now() + 60_000 });
  await until(() => (rowOf("#94-a")?.textContent?.includes("分けた先: #120") ? rowOf("#94-a") : null), "分けた先を出さない");
  expect(rowOf("#94-a")!.textContent).not.toContain("見送りから別イシューに替えました");
});

for (const [what, pr, labels] of [
  ["PR の状態が分からない回", 999, ["別イシューに"]],
  ["PR のない回", null, ["採用に替える", "別イシューに"]],
] as const) {
  test(`${what}の見送りの指摘の行は、長押しのメニューに「${labels.join("」「")}」を出す`, async () => {
    const scene = structuredClone(repoIssueScene);
    for (const round of scene.payloads.findings[55] as { pr: number | null }[]) round.pr = pr;
    await openConsole({ path: `/r/${scope}?view=issues&issue=55`, scene });
    await until(() => rowOf("#55-a"), "#55-a の行が出ない");
    window.__setFinding("#55-a", { state: "declined", reason: "今回の範囲の外" });
    await contextMenu((await until(() => rowOf("#55-a")?.querySelector<HTMLElement>("[aria-haspopup=menu]"), "見送りにした #55-a の行が長押しで開けない"))!);
    await until(menuItem("別イシューに"), "メニューが開かない");
    expect(menuItems().map((el) => el.textContent)).toEqual([...labels]);
  });
}

test("マウスの左ボタンの長押しで開いたら、離した pointerup が行に届かなくても、触れている印（行の地）を外す", async () => {
  await open(49);
  const target = (await until(() => rowOf("#94-a")?.querySelector<HTMLElement>("[aria-haspopup=menu]"), "#94-a の行が出ない"))!;
  const init = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: 10, clientY: 10 };
  target.dispatchEvent(new PointerEvent("pointerdown", init));
  await settle();
  expect(target.hasAttribute("data-pressed")).toBe(true);
  await until(menuItem("別イシューに"), "長押しでメニューが開かない", 2000);
  await settle();
  expect(target.hasAttribute("data-open")).toBe(true);
  expect(target.hasAttribute("data-pressed")).toBe(false);
  // 離した pointerup はメニューの下敷きに落ちる
  document.body.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0 }));
  await settle();
  expect(target.hasAttribute("data-pressed")).toBe(false);
});

test("見送りでない指摘の行は、長押しのメニューを持たない", async () => {
  await open(55);
  const row = (await until(() => rowOf("#55-a"), "#55-a の行が出ない"))!;
  expect(row.querySelector("[aria-haspopup=menu]")).toBeNull();
  for (const ref of ["#55-b", "#55-c"]) expect($(`li[data-ref="${ref}"]`).querySelector("[aria-haspopup=menu]")).toBeNull();
});
