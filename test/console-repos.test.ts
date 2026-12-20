// 新しいコンソール（console/）のリポジトリの画面の決め方（repos-model.ts）。今のコンソール（panel/view-repos.js）と同じ決め方か。
import { expect, test } from "bun:test";
import type { Persona } from "../console/den.ts";
import { conflictWhy, dirFor, draftChanged, draftOf, editInput, emojiOf, keepOrder, lineList, napAllCounts, napAllDone, napAllLines, normRepo, repoTitle, rosterKey, scanDoneToast, scanItems, workingOf } from "../console/repos-model.ts";

const repo = { name: "momy", repo: "cognitom/momy", path: "~/projects/momy/", emoji: "", display_name: "", group: null, present: true, merge_branches: ["main"], excluded_dirs: ["test"] };
const p = (id: string, state: string, session_id: string | null = "s") => ({ id, repo: "den", display_name: id, emoji: "🦊", role: null, state, session_id }) as Persona;

test("並びは前に決めたものを保ち、増えたものを後ろに足し、消えたものを外す", () => {
  expect(keepOrder(["b", "a", "x"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
  expect(keepOrder([], ["a", "b"])).toEqual(["a", "b"]);
});

test("表示の名前と絵文字。空と ZWJ の絵文字は 💻、表示名が空なら保存先の名前", () => {
  expect(emojiOf(repo)).toBe("💻");
  expect(emojiOf({ emoji: "👩‍💻" })).toBe("💻");
  expect(emojiOf({ emoji: "🦊" })).toBe("🦊");
  expect(repoTitle(repo)).toBe("momy");
  expect(repoTitle({ ...repo, display_name: "モミ" })).toBe("モミ");
});

test("追加の保存先は、URL や SSH の形からも owner/repo を読んで入れる", () => {
  expect(normRepo("git@github.com:cognitom/hissue.git")).toBe("cognitom/hissue");
  expect(normRepo("https://github.com/cognitom/hissue/tree/main/src")).toBe("cognitom/hissue");
  expect(dirFor("cognitom/hissue")).toBe("~/projects/hissue");
  expect(dirFor("cognitom")).toBe("");
});

test("設定は、変えたものだけを変えたとみなし、対象外フォルダは欄を変えたときだけ送る", () => {
  const d = draftOf(repo);
  expect(draftChanged(repo, d)).toBe(false);
  expect(draftChanged(repo, { ...d, branches: " main \n\nmain" })).toBe(false);
  expect(editInput(repo, { ...d, emoji: " 🌉 " })).toEqual({ name: "momy", emoji: "🌉", display_name: "", group: null, merge_branches: ["main"] });
  expect(editInput(repo, { ...d, excludedDirs: "spec\nspec\n e2e " })).toEqual({ name: "momy", emoji: "", display_name: "", group: null, merge_branches: ["main"], excluded_dirs: ["spec", "e2e"] });
  expect(lineList(" a \n\nb\na")).toEqual(["a", "b"]);
});

test("ひと眠り（全員）は、セッションのある人格だけを数え、0 人の行は出さない", () => {
  const counts = napAllCounts([p("a", "online"), p("b", "starting"), p("c", "offline"), p("d", "error"), p("e", "online", null)]);
  expect(counts).toEqual({ now: 2, later: 1 });
  expect(napAllLines(counts)).toEqual(["オンラインの 2 人には、今すぐ声をかけます", "オフの 1 人には、次にオンになったときに声をかけます"]);
  expect(napAllLines({ now: 0, later: 3 })).toEqual(["オフの 3 人には、次にオンになったときに声をかけます"]);
  expect(napAllDone({ now: 2, later: 1 })).toBe("2 人にひと眠りの声をかけました。オフの 1 人には、次にオンになったときに声をかけます");
  expect(napAllDone({})).toBe("ひと眠りを頼める人格はいませんでした");
});

test("スキャンの行と理由、追加し終えた知らせ", () => {
  const items = scanItems({
    candidates: [{ name: "toy", repo: "c/toy", path: "~/p/toy" }],
    conflicts: [{ name: "den", repo: "f/den", path: "~/w/den", existing: { name: "den", repo: "c/den", path: "~/p/den" } }],
    skipped: [{ path: "~/p/scratch", reason: "origin がありません" }],
  });
  expect(items.map((i) => `${i.name}:${i.ok}:${i.why ?? ""}`)).toEqual(["toy:true:", "den:false:保存先の名前「den」が c/den と重なります", "scratch:false:origin がありません"]);
  expect(conflictWhy({ name: "x", repo: "C/Den", path: "~/x", existing: { name: "den", repo: "c/den", path: "~/p/den" } })).toBe("c/den はもう追加してあります（~/p/den）");
  expect(scanDoneToast(1, 1)).toBe("スキャンから 1 件追加しました、1 件追加できませんでした");
});

test("対応中の番号は 3 件以上なら 1 件目と残りの数、オフなら出さない", () => {
  const act = { id: "a", working: [{ number: 1 }, { number: 2 }, { number: 3 }] };
  expect(workingOf(p("a", "online"), act)).toEqual({ all: "#1 #2 #3", shown: "#1 +2" });
  expect(workingOf(p("a", "offline"), act)).toEqual({ all: "", shown: "" });
});

test("顔ぶれの鍵は、状態と記録では変わらない", () => {
  expect(rosterKey([p("a", "online"), p("b", "offline")])).toBe(rosterKey([{ ...p("b", "online"), last_active: 5 }, p("a", "offline")]));
  expect(rosterKey([p("a", "online")])).not.toBe(rosterKey([{ ...p("a", "online"), display_name: "A" }]));
});
