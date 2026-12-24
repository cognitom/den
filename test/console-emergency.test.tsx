// リポジトリの緊急停止と再開（#1337。console/ReposView.tsx・console/StopBand.tsx）の動きを、仮の DOM で確かめる。見た目は撮影（test/panel/shots-panel2-stop.mjs）が撮る。
import { $, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { afterEach, expect, test } from "bun:test";
import { STOP_HOLD_MS } from "../console/work-data.ts";
import { membersScene, repoIssuesScene, reposScene } from "./panel/scenes.mjs";
import { SEED, fakeRepos } from "./panel/shots-repos.mjs";

useConsoleDom();
afterEach(() => {
  window.__slow = {};
  window.__fail = {};
});

declare global {
  interface Window {
    __calls: { tool: string; input: Record<string, unknown> }[];
    __slow?: Record<string, number>;
    __fail?: Record<string, boolean>;
  }
}

const wide = { width: 1440, height: 960 }, narrow = { width: 444, height: 858 };
const card = (name: string) => `[data-testid=repo-card][data-repo=${name}]`;
const bands = () => [...document.querySelectorAll("[data-testid=stop-band]")];
const sent = (tool: string) => window.__calls.filter((c) => c.tool === tool).map((c) => c.input);
const openRepos = async (size = wide) => {
  await openConsole({ path: "/r/den?view=repos", scene: reposScene, ...size, fakes: [() => fakeRepos(SEED)] });
  await until(() => document.querySelector(`${card("den")} [data-testid=repo-stop]`), "カードが出ない");
};
/** 確かめのダイアログ（トーストも alertdialog なので、中身から探す）。 */
const ask = () => document.querySelector<HTMLElement>("[data-testid=repo-sheet-stop]")?.closest<HTMLElement>("[role=alertdialog]") ?? null;
const stoppedScene = <S extends typeof membersScene | typeof repoIssuesScene>(scene: S) => ({ ...scene, payloads: { ...scene.payloads, daemon: { ...scene.payloads.daemon, emergency_stops: [scene.scope] } } }) as S;

for (const size of [wide, narrow])
  test(`${size.width}px: 「緊急停止」は確かめてから 1 回だけ送り、カードに帯を出す。停止中は押せない。「再開」で帯が消え、また押せる`, async () => {
    await openRepos(size);
    await press(`${card("den")} [data-testid=repo-stop]`);
    const dialog = (await until(ask, "確かめが出ない"))!;
    expect(dialog.textContent).toContain("🦊 den を緊急停止しますか");
    expect(dialog.textContent).toContain("オンラインの 2 人の作業を、裏で動かしているコマンドも含めて止めます。マージ権も外れます。");
    expect(sent("emergency_stop")).toEqual([]);
    const go = $("[data-testid=repo-stop-go]");
    go.click();
    go.click();
    await until(() => bands().length === 1, "帯が出ない");
    expect(sent("emergency_stop")).toEqual([{ repo: "den" }]);
    expect(bands()[0]!.closest("[data-repo]")?.getAttribute("data-repo")).toBe("den");
    expect(bands()[0]!.textContent).toBe("緊急停止中再開");
    await until(() => document.body.textContent?.includes("den を緊急停止しました"), "止めたことを知らせない");
    expect($(`${card("den")} [data-testid=repo-stop]`).hasAttribute("disabled")).toBe(true);
    window.__slow = { emergency_resume: 50 };
    const resume = bands()[0]!.querySelector("button")!;
    expect(resume.getAttribute("aria-label")).toBe("den を再開");
    resume.click();
    resume.click();
    await until(() => bands().length === 0, "「再開」で帯が消えない");
    expect(sent("emergency_resume")).toEqual([{ repo: "den" }]);
    await until(() => !$(`${card("den")} [data-testid=repo-stop]`).hasAttribute("disabled"), "再開しても「緊急停止」を押せない");
  });

for (const size of [wide, narrow])
  test(`${size.width}px: ホームは、緊急停止中のリポジトリをタイムラインの列に 1 行ずつ出し、「再開」はその行だけを再開する`, async () => {
    const scene = { ...reposScene, payloads: { ...reposScene.payloads, daemon: { ...reposScene.payloads.daemon, emergency_stops: ["den", "recipes"] } } };
    await openConsole({ path: "/", scene, ...size });
    const rows = () => [...document.querySelectorAll("[data-testid=stop-bands] > [data-stop-repo]")];
    await until(() => rows().length === 2, "帯が 2 行にならない");
    expect(document.querySelectorAll("[data-testid=stop-bands]").length).toBe(1);
    expect($("[data-testid=stop-bands]").closest("section")?.getAttribute("aria-label")).toBe("タイムライン");
    expect(rows().map((el) => el.textContent)).toEqual(["🦊den緊急停止中再開", "🍳レシピ集緊急停止中再開"]);
    expect(rows().map((el) => el.querySelector("button")!.getAttribute("aria-label"))).toEqual(["den を再開", "レシピ集 を再開"]);
    await press(rows()[1]!.querySelector("button"));
    await until(() => rows().length === 1, "再開した行が消えない");
    expect(rows()[0]!.getAttribute("data-stop-repo")).toBe("den");
    expect(sent("emergency_resume")).toEqual([{ repo: "recipes" }]);
    await settle(STOP_HOLD_MS + 50);
    await press(rows()[0]!.querySelector("button"));
    await until(() => !document.querySelector("[data-testid=stop-bands]"), "両方を再開しても帯が残る");
    expect(sent("emergency_resume")).toEqual([{ repo: "recipes" }, { repo: "den" }]);
  });

test("ホームで「再開」を素早く 2 度押しても、上がってきた隣のリポジトリは再開しない。間を置けば再開できる", async () => {
  const scene = { ...reposScene, payloads: { ...reposScene.payloads, daemon: { ...reposScene.payloads.daemon, emergency_stops: ["den", "recipes"] } } };
  await openConsole({ path: "/", scene, ...wide });
  const buttons = () => [...document.querySelectorAll<HTMLElement>("[data-testid=stop-bands] button")];
  await until(() => buttons().length === 2, "帯が 2 行にならない");
  buttons()[0]!.click();
  await until(() => buttons().length === 1, "再開した行が消えない");
  // 行が消えた直後の 2 度目は、上がってきた行に当たっても受け付けない
  buttons()[0]!.click();
  await settle(100);
  buttons()[0]!.click();
  await settle(100);
  expect(sent("emergency_resume")).toEqual([{ repo: "den" }]);
  expect(buttons().map((el) => el.getAttribute("aria-label"))).toEqual(["レシピ集 を再開"]);
  await settle(STOP_HOLD_MS);
  buttons()[0]!.click();
  await until(() => buttons().length === 0, "間を置いても再開できない");
  expect(sent("emergency_resume")).toEqual([{ repo: "den" }, { repo: "recipes" }]);
});

test("ホームで 1 つを再開している間も、別の行の「再開」は送れる。同じ行は 1 回だけ送る", async () => {
  const scene = { ...reposScene, payloads: { ...reposScene.payloads, daemon: { ...reposScene.payloads.daemon, emergency_stops: ["den", "recipes"] } } };
  await openConsole({ path: "/", scene, ...wide });
  const buttons = () => [...document.querySelectorAll<HTMLElement>("[data-testid=stop-bands] button")];
  await until(() => buttons().length === 2, "帯が 2 行にならない");
  window.__slow = { emergency_resume: 50 };
  const [first, second] = buttons();
  first!.click();
  first!.click();
  second!.click();
  await until(() => buttons().length === 0, "両方を再開しても帯が残る");
  expect(sent("emergency_resume")).toEqual([{ repo: "den" }, { repo: "recipes" }]);
});

test("確かめを開いている間にほかのコンソールで緊急停止したら、確かめの「緊急停止」も押せない", async () => {
  await openRepos();
  await press(`${card("den")} [data-testid=repo-stop]`);
  await until(ask, "確かめが出ない");
  expect($("[data-testid=repo-stop-go]").hasAttribute("disabled")).toBe(false);
  // ほかのコンソールの代わりに、den を直接呼ぶ
  await fetch("/api/emergency_stop", { method: "POST", body: JSON.stringify({ repo: "den" }) });
  await until(() => bands().length === 1, "帯が出ない");
  expect(ask()).not.toBeNull();
  expect($("[data-testid=repo-stop-go]").hasAttribute("disabled")).toBe(true);
});

test("「キャンセル」では送らない。オンラインの人格がいないカードと、ローカルにないカードでは押せない", async () => {
  await openRepos();
  await press(`${card("den")} [data-testid=repo-stop]`);
  const dialog = (await until(ask, "確かめが出ない"))!;
  await press([...dialog.querySelectorAll("button")].find((b) => b.textContent === "キャンセル")!);
  await until(() => !ask(), "確かめが閉じない");
  expect(sent("emergency_stop")).toEqual([]);
  for (const name of ["dotfiles", "running"]) expect($(`${card(name)} [data-testid=repo-stop]`).hasAttribute("disabled")).toBe(true);
});

const failure = (what: string) => () => document.body.textContent?.includes(`${what}の結果を確かめられませんでした`) ?? false;

test("緊急停止できなければ知らせる", async () => {
  await openRepos();
  window.__fail = { emergency_stop: true };
  await press(`${card("den")} [data-testid=repo-stop]`);
  await until(ask, "確かめが出ない");
  await press("[data-testid=repo-stop-go]");
  await until(failure("緊急停止"), "失敗を知らせない");
  expect(bands()).toEqual([]);
});

test("再開できなければ知らせて帯を残し、もう一度押せる", async () => {
  await openConsole({ path: "/r/den?view=members", scene: stoppedScene(membersScene), ...wide });
  await until(() => bands().length === 1, "帯が出ない");
  window.__fail = { emergency_resume: true };
  const resume = () => bands()[0]!.querySelector("button")!;
  await press(resume());
  await until(failure("再開"), "失敗を知らせない");
  expect(bands().length).toBe(1);
  window.__fail = {};
  await press(resume());
  await until(() => bands().length === 0, "もう一度押しても帯が消えない");
  expect(sent("emergency_resume")).toEqual([{ repo: "den" }, { repo: "den" }]);
});

test("イシューの画面は、一覧の列にだけ帯を出す", async () => {
  for (const size of [wide, narrow]) {
    await openConsole({ path: `/r/${repoIssuesScene.scope}?view=issues`, scene: stoppedScene(repoIssuesScene), ...size });
    await until(() => bands().length > 0, "帯が出ない");
    expect(bands().map((el) => el.closest("section")?.getAttribute("aria-label"))).toEqual(["イシューの一覧"]);
  }
});

test("担当の画面は、列を並べる幅では出来事の列だけに、1 列では担当のそれぞれの列に帯を出し、「再開」で消える", async () => {
  await openConsole({ path: "/r/den?view=members", scene: stoppedScene(membersScene), ...wide });
  await until(() => bands().length > 0, "帯が出ない");
  expect(bands().map((el) => el.closest("section")?.getAttribute("data-testid"))).toEqual(["member-log"]);
  await openConsole({ path: "/r/den?view=members", scene: stoppedScene(membersScene), ...narrow });
  await until(() => bands().length > 0, "1 列で帯が出ない");
  const columns = [...document.querySelectorAll("#mcols > section")];
  expect(columns.length).toBeGreaterThan(1);
  expect(columns.every((el) => el.querySelectorAll("[data-testid=stop-band]").length === 1)).toBe(true);
  await press(bands()[0]!.querySelector("button")!);
  await until(() => bands().length === 0, "「再開」で帯が消えない");
});
