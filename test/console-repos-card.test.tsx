// リポジトリの画面のカードの下の段（「担当を増やす」と「設定」。#1433。console/ReposView.tsx）の動きを、仮の DOM で確かめる。「緊急停止」の動きは console-emergency.test.tsx。
// 場面は撮影と同じ reposScene と、shots-repos.mjs の代用品のリポジトリ（fakeRepos・SEED。running はローカルにない）。見た目は撮影（shots-panel2-repos.mjs）が撮る。
import { $, openConsole, press, until, useConsoleDom } from "./console-dom.tsx";
import { describe, expect, test } from "bun:test";
import { reposScene } from "./panel/scenes.mjs";
import { SEED, fakeRepos } from "./panel/shots-repos.mjs";

useConsoleDom();

const SIZES = [
  { width: 444, height: 858 },
  { width: 1440, height: 960 },
];
const card = (name: string) => `[data-testid=repo-card][data-repo=${name}]`;
const open = async (size: { width: number; height: number }) => {
  await openConsole({ path: "/r/den?view=repos", scene: reposScene, ...size, fakes: [() => fakeRepos(SEED)] });
  await until(() => document.querySelector(`${card("running")} [data-testid=repo-edit]`), "カードが出ない");
};
const sheet = () => document.querySelector<HTMLElement>("[data-testid=dialog], [data-testid=sheet]");

for (const size of SIZES) describe(`${size.width}px`, () => {
  test("どのカードも下の段に「緊急停止」「担当を増やす」「設定」を並べる", async () => {
    await open(size);
    const cards = [...document.querySelectorAll<HTMLElement>("[data-testid=repo-card]")];
    expect(cards.length).toBe(SEED.repos.length);
    for (const c of cards) {
      expect([...c.querySelectorAll("[data-testid=repo-stop], [data-testid=repo-split], [data-testid=repo-edit]")].map((el) => el.textContent)).toEqual(["緊急停止", "担当を増やす", "設定"]);
    }
  });

  test("「担当を増やす」で、そのリポジトリのメインに担当を増やすシートを開き、閉じたら押したボタンに戻る", async () => {
    await open(size);
    const add = $(`${card("dotfiles")} [data-testid=repo-split]`);
    expect(add.hasAttribute("disabled")).toBe(false);
    await press(add);
    const form = await until(() => document.querySelector("[data-testid=split-form]"), "担当を増やすシートが開かない");
    const dlg = form!.closest("[role=dialog]")!;
    expect(dlg.querySelector("[slot=title], h2")?.textContent).toBe("dotfiles に担当を増やす");
    await press(dlg.querySelector<HTMLElement>("[aria-label=閉じる]"));
    await until(() => !document.querySelector("[data-testid=split-form]"), "担当を増やすシートが閉じない");
    await until(() => document.activeElement === $(`${card("dotfiles")} [data-testid=repo-split]`), "閉じた後に「担当を増やす」に戻らない");
  });

  test("ローカルにないリポジトリでは「担当を増やす」を押せず、「設定」は押せる", async () => {
    await open(size);
    expect($(`${card("running")} [data-testid=repo-split]`).hasAttribute("disabled")).toBe(true);
    const edit = $(`${card("running")} [data-testid=repo-edit]`);
    expect(edit.getAttribute("aria-label")).toBe("ランニング記録 の設定");
    await press(edit);
    await until(() => document.querySelector("[data-testid=repo-sheet-edit]") && sheet(), "設定のシートが開かない");
    expect(document.querySelector("[data-testid=split-form]")).toBeNull();
  });
});
