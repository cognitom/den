import { expect, test } from "bun:test";

import { denEvent, denUseOf, finishDenUse, foundText, mcpToolOf, reviewArgsOf, reviewCommandOf, reviewEvent, reviewUseOf, toolNameOf, toolUseOf, useEvent } from "../src/transcript/uses.ts";

const text = (name: string, input: object, cwd?: string, home = "/home/me") => {
  const use = toolUseOf(name, input, cwd, home);
  return use === null ? null : useEvent(use, false).text;
};

test("一覧に取得する名前は、ツールとスキルの記録で扱う名前。文を作れない呼び出しも取得し、形に合わない名前は取得しない", () => {
  expect(toolNameOf("Read", {})).toEqual({ name: "Read", kind: "tool", server: null });
  expect(toolNameOf("WebFetch", {})).toEqual({ name: "WebFetch", kind: "tool", server: null });
  expect(toolNameOf("Artifact", { action: "list" })).toEqual({ name: "Artifact", kind: "tool", server: null });
  expect(toolNameOf("mcp__a__b__c", {})).toEqual({ name: "b__c", kind: "mcp", server: "a" });
  expect(toolNameOf("Skill", { skill: "/code-review" })).toEqual({ name: "code-review", kind: "skill", server: null });
  for (const [name, input] of [
    ["Bash", {}],
    ["SendMessage", {}],
    ["mcp__den__get_persona", {}],
    ["mcp__plugin_den_den__turn_on", {}],
    ["mcp__a", {}],
    ["Skill", { skill: "den:oyasumi" }],
    ["Skill", { skill: "bad name" }],
    ["Skill", {}],
    ["bad name", {}],
    ["", {}],
  ] as const) {
    expect(toolNameOf(name, input)).toBeNull();
  }
  expect(toolNameOf(1, {})).toBeNull();
  expect(foundText({ name: "Read", kind: "tool", server: null })).toBe("新しいツール Read が見つかった");
  expect(foundText({ name: "publish", kind: "mcp", server: "claude-artifacts" })).toBe("新しいツール claude-artifacts の publish が見つかった");
  expect(foundText({ name: "code-review", kind: "skill", server: null })).toBe("新しいスキル code-review が見つかった");
  // 名前は文に出す語と同じく 100 字で切る
  expect(foundText({ name: "a".repeat(150), kind: "tool", server: null })).toBe(`新しいツール ${"a".repeat(100)}… が見つかった`);
  expect(foundText({ name: "t", kind: "mcp", server: "s".repeat(150) })).toBe(`新しいツール ${"s".repeat(100)}… の t が見つかった`);
});

test("MCP のツールの名前は、mcp__ の後の最初の __ でサーバーとツールに分ける", () => {
  expect(mcpToolOf("mcp__a__b__c")).toEqual({ server: "a", tool: "b__c" });
  expect(mcpToolOf("mcp__a")).toBeNull();
  expect(mcpToolOf("Read")).toBeNull();
  // サーバーが den で終わる語（`_den` か `den`）だけを den のツールとみなす
  expect(text("mcp__plugin_den_den__turn_on", {})).toBeNull();
  expect(text("mcp__den__x", {})).toBeNull();
  expect(text("mcp__garden__x", {})).toBe("garden の x");
  expect(text("mcp__den_x__y", {})).toBe("den_x の y");
});

test("スキルの名前は、英数字と :・.・-・_ だけで 100 字までのもの。den のスキルは den:nap だけ出す", () => {
  expect(text("Skill", { skill: "/engineering:code-review" })).toBe("engineering:code-review を使った");
  expect(text("Skill", { skill: "a".repeat(100) })).toBe(`${"a".repeat(100)} を使った`);
  expect(text("Skill", { skill: "a".repeat(101) })).toBeNull();
  expect(text("Skill", { skill: "a b" })).toBeNull();
  expect(text("Skill", { skill: "den:oyasumi" })).toBeNull();
  expect(text("Skill", {})).toBeNull();
  // den のスキルのうち den:nap だけは、ほかのスキルと同じく出し、一覧にも取得する
  expect(text("Skill", { skill: "den:nap" })).toBe("den:nap を使った");
  expect(toolNameOf("Skill", { skill: "/den:nap" })).toEqual({ name: "den:nap", kind: "skill", server: null });
});

test("den のツールは turn_on・turn_off・record_findings・import_github_reviews だけを記録にする。ほかの den のツールと、den でないサーバーの同じ名前は検出しない", () => {
  expect(denUseOf("mcp__plugin_den_den__turn_on", { id: " a " })).toEqual({ tool: "den", op: "turn_on", id: "a" });
  expect(denUseOf("mcp__den__turn_off", {})).toEqual({ tool: "den", op: "turn_off", id: null });
  expect(denUseOf("mcp__den__record_findings", { repo: "a", issue: 1, pr: 0, findings: [{}] })).toEqual({
    tool: "den",
    op: "record_findings",
    repo: "a",
    issue: 1,
    pr: null,
    count: 1,
  });
  expect(denUseOf("mcp__den__retire", { id: "a" })).toBeNull();
  expect(denUseOf("mcp__garden__turn_on", { id: "a" })).toBeNull();
  const names = () => null;
  expect(denEvent({ tool: "den", op: "turn_on", id: null }, false, names, names).text).toBe("人格 を起こした");
  // 結果が読めなければ、入力の数と番号で出す（リポジトリが分からなければ url なし）
  const use = denUseOf("mcp__den__record_findings", { repo: "x", issue: 9, findings: [] })!;
  expect(finishDenUse(use, "not json", false)).toBe(use);
  expect(denEvent(use, false, names, names)).toEqual({ kind: "tool", text: "#9 の指摘なしを記録した", tags: ["tool"], url: null });
  // 形に合わない指し方は読まない
  expect(finishDenUse(use, JSON.stringify({ repo_full: "o/a", issue: 9, pr: null, findings: [{ ref: "x", summary: "s" }] }), false)).toBe(use);
  const done = finishDenUse(use, JSON.stringify({ repo_full: "o/a", issue: 9, pr: null, findings: [{ ref: "#9-a", summary: "s" }] }), false);
  expect(denEvent(done, false, names, names)).toEqual({
    kind: "tool",
    text: "#9 の指摘を 1 件記録した",
    tags: ["tool"],
    url: "https://github.com/o/a/issues/9",
    findings: [{ ref: "#9-a", summary: "s" }],
  });
});

test("den のツール import_github_reviews も、record_findings と同じく記録にし、取り込んだ指摘を記録に添える", () => {
  const names = () => null;
  const use = denUseOf("mcp__plugin_den_den__import_github_reviews", { repo: "a", issue: 90, pr: 85 })!;
  expect(use).toEqual({ tool: "den", op: "import_github_reviews", repo: "a", issue: 90, pr: 85, count: null });
  const repoOf = () => "o/a";
  expect(denEvent(use, true, names, repoOf)).toEqual({ kind: "tool", text: "PR #85 の GitHub のレビューを取り込んだ（失敗）", tags: ["tool"], url: "https://github.com/o/a/pull/85" });
  const result = (round: number | null, findings: object[]) => JSON.stringify({ repo_full: "o/a", issue: 90, round, pr: 85, findings });
  expect(denEvent(finishDenUse(use, result(2, [{ ref: "#85-c", summary: "名前" }]), false), false, names, names)).toEqual({
    kind: "tool",
    text: "PR #85 の GitHub のレビューから指摘を 1 件取り込んだ",
    tags: ["tool"],
    url: "https://github.com/o/a/pull/85",
    findings: [{ ref: "#85-c", summary: "名前" }],
  });
  expect(denEvent(finishDenUse(use, result(3, []), false), false, names, names).text).toBe("PR #85 の GitHub のレビューを取り込んだ（指摘なし）");
  expect(denEvent(finishDenUse(use, result(null, []), false), false, names, names).text).toBe("PR #85 の GitHub のレビューに新しいものはなかった");
  // 主語がなければ、頭に空白を付けない
  expect(denEvent(denUseOf("mcp__den__import_github_reviews", {})!, false, names, names).text).toBe("GitHub のレビューを取り込んだ");
});

test("レビューのスキルは、引数の最初の PR の番号か PR の URL を対象にする。対象が PR と読めない呼び出しとほかのスキルは検出しない", () => {
  const review = (args?: unknown, skill = "code-review") => reviewUseOf("Skill", { skill, ...(args === undefined ? {} : { args }) });
  expect(review("85")).toEqual({ tool: "review", skill: "code-review", repo: null, pr: 85, args: "85" });
  expect(review("high #85 --comment", "/code-review")).toEqual({ tool: "review", skill: "code-review", repo: null, pr: 85, args: "high #85 --comment" });
  expect(review("--max-findings 3 high 85 86")).toMatchObject({ repo: null, pr: 85 });
  expect(review("--include-pre-existing --include-nits 85")).toEqual({ tool: "review", skill: "code-review", repo: null, pr: 85, args: "--include-pre-existing --include-nits 85" });
  expect(review("https://github.com/O/a.b/pull/85/files")).toEqual({ tool: "review", skill: "code-review", repo: "O/a.b", pr: 85, args: "https://github.com/O/a.b/pull/85/files" });
  // 引数は 1 行にして伏せ、200 字で切って（後ろに … を付けて）残す
  expect(review("medium\n  85\t--include-nits")?.args).toBe("medium 85 --include-nits");
  expect(review(`high 85 ${"x".repeat(300)}`)?.args).toBe(`high 85 ${"x".repeat(192)}…`);
  for (const args of [undefined, "", "high", "--max-findings 85", "fix/85", "src/85.ts", "https://github.com/o/a/issues/85", "0", 85]) expect(review(args)).toBeNull();
  expect(review("85", "engineering:code-review")).toBeNull();
  expect(reviewUseOf("Bash", { skill: "code-review", args: "85" })).toBeNull();
  // 利用者が打ったスラッシュコマンドも、同じ決め方で読む
  const typed = (name: string, args?: string) => `<command-message>x</command-message>\n<command-name>${name}</command-name>${args === undefined ? "" : `\n<command-args>${args}</command-args>`}`;
  expect(reviewCommandOf(typed("/code-review", "high 85"))).toEqual({ tool: "review", skill: "code-review", repo: null, pr: 85, args: "high 85" });
  expect(reviewCommandOf(typed("/code-review", "--include-pre-existing --include-nits 85"))).toEqual({
    tool: "review",
    skill: "code-review",
    repo: null,
    pr: 85,
    args: "--include-pre-existing --include-nits 85",
  });
  expect(reviewCommandOf(typed("/code-review", "https://github.com/o/b/pull/3"))).toMatchObject({ repo: "o/b", pr: 3 });
  for (const text of [typed("/code-review"), typed("/code-review", "high"), typed("/simplify", "85"), typed("/engineering:code-review", "85"), "/code-review 85"]) expect(reviewCommandOf(text)).toBeNull();
  // 記録のリンク先は PR。番号だけなら呼んだ人格のリポジトリ
  // 引数を括弧で添え、引数を読み戻せる（引数を残す前の記録は空文字列）
  expect(reviewEvent(review("high 85")!, false, "o/a")).toEqual({ kind: "tool", text: "code-review を使った（high 85）", tags: ["tool"], url: "https://github.com/o/a/pull/85" });
  expect(reviewEvent(review("https://github.com/o/b/pull/3")!, true, "o/a")).toMatchObject({ text: "code-review を使った（https://github.com/o/b/pull/3）（失敗）", url: "https://github.com/o/b/pull/3" });
  expect(reviewEvent({ tool: "review", skill: "code-review", repo: null, pr: 85 }, false, "o/a").text).toBe("code-review を使った");
  expect(reviewArgsOf("code-review を使った（medium --include-nits 85）")).toBe("medium --include-nits 85");
  expect(reviewArgsOf("code-review を使った")).toBe("");
  for (const text of ["simplify を使った（85）", "code-review を使った（85", "engineering:code-review を使った"]) expect(reviewArgsOf(text)).toBeNull();
});

test("文に出す語は、1 行にまとめて幅のない空白などを外し、伏せてから 100 字で切る", () => {
  const long = "あ".repeat(120);
  expect(text("Monitor", { description: long })).toBe(`「${"あ".repeat(100)}…」を見張った`);
  expect(text("Monitor", { description: " a\n\tb‮c " })).toBe("「a bc」を見張った");
  const secret = `ghp_${"a".repeat(36)}`;
  expect(text("Agent", { description: `token ${secret}` })).not.toContain(secret);
  expect(text("Agent", { description: " \n " })).toBe("サブエージェントを頼んだ");
});

test("パスは作業ディレクトリからの相対。外のパスと相対のパスは書かれたまま", () => {
  expect(text("Edit", { file_path: "/w/a/src/x.ts" }, "/w/a")).toBe("src/x.ts を編集した");
  expect(text("Edit", { file_path: "/w/ab/x.ts" }, "/w/a")).toBe("/w/ab/x.ts を編集した");
  expect(text("Edit", { file_path: "/w/x.ts" }, "/w/a")).toBe("/w/x.ts を編集した");
  expect(text("Edit", { file_path: "/w" }, "/w/a")).toBe("/w を編集した");
  // `..` で始まる名前のファイルは中
  expect(text("Edit", { file_path: "/w/a/..env.local" }, "/w/a")).toBe("..env.local を編集した");
  expect(text("Write", { file_path: "x.ts" }, "/w/a")).toBe("x.ts に書き込んだ");
  expect(text("Write", { file_path: "/w/a/x.ts" })).toBe("/w/a/x.ts に書き込んだ");
});

test("作業ディレクトリの外で、ホームの下のパスは ~/ から始める", () => {
  expect(text("Write", { file_path: "/home/me/.config/den/memory/den/a.md" }, "/w/a")).toBe("~/.config/den/memory/den/a.md に書き込んだ");
  expect(text("Edit", { file_path: "/home/me/.claude/CLAUDE.md" }, "/w/a", "/home/me/")).toBe("~/.claude/CLAUDE.md を編集した");
  expect(text("Edit", { file_path: "/home/me" }, "/w/a")).toBe("~ を編集した");
  expect(text("NotebookEdit", { notebook_path: "/home/me/n.ipynb" })).toBe("~/n.ipynb を編集した");
  // 作業ディレクトリがホームの下なら、中のパスは作業ディレクトリからの相対
  expect(text("Edit", { file_path: "/home/me/repo/src/x.ts" }, "/home/me/repo")).toBe("src/x.ts を編集した");
  expect(text("Edit", { file_path: "/home/me/other/x.ts" }, "/home/me/repo")).toBe("~/other/x.ts を編集した");
  // 名前が同じ頭で始まるだけのディレクトリはホームの下でない
  expect(text("Edit", { file_path: "/home/meow/x.ts" }, "/w/a")).toBe("/home/meow/x.ts を編集した");
  // 相対で書かれたパスは書かれたまま
  expect(text("Write", { file_path: "home/me/x.ts" }, "/w/a")).toBe("home/me/x.ts に書き込んだ");
});

test("Artifact のタイトルは title、なければ file_path のファイル名、なければ url。list・quickstart は出さない", () => {
  expect(text("Artifact", { title: "報告", file_path: "/x/a.html" })).toBe("アーティファクト 報告 を出した");
  expect(text("Artifact", { action: "publish" })).toBe("アーティファクトを出した");
  expect(text("Artifact", { action: "read", url: "https://u:p@claude.ai/artifact/1" })).toBe("アーティファクト https://claude.ai/artifact/1 を読んだ");
  expect(text("Artifact", { action: "quickstart", intent: "other" })).toBeNull();
  expect(text("Artifact", { action: "pin" })).toBe("Artifact");
  // 資産の上げ
  expect(text("Artifact", { url: "https://claude.ai/artifact/1", file_path: "/x/logo.png", asset: true })).toBe("アーティファクトに logo.png を上げた");
  expect(text("Artifact", { url: "https://claude.ai/artifact/1", file_paths: ["/x/a.png", "/x/b.png", "c.woff2"], asset: true })).toBe("アーティファクトに a.png ほか 2 件を上げた");
  expect(text("Artifact", { url: "https://claude.ai/artifact/1", from_url: "https://claude.ai/artifact/2", asset_ids: ["x"], asset: true })).toBe("アーティファクトに上げた");
});

test("SendUserFile・AskUserQuestion・TaskStop と、Bash・SendMessage", () => {
  expect(text("SendUserFile", { files: ["/a/r.md"] })).toBe("r.md を送った");
  expect(text("SendUserFile", { files: ["/a/r.md", "s.png"] })).toBe("r.md ほか 1 件を送った");
  expect(text("AskUserQuestion", { questions: [{ question: "A？" }, { question: "B？" }] })).toBe("「A？」と聞いた");
  expect(text("TaskStop", { task_id: "x" })).toBe("バックグラウンドタスクを止めた");
  expect(text("Bash", { command: "ls" })).toBeNull();
  expect(text("SendMessage", { to: "den" })).toBeNull();
});

test("失敗したものは文の後ろに（失敗）を付ける", () => {
  expect(useEvent({ tool: "use", text: "Read" }, true)).toEqual({ kind: "tool", text: "Read（失敗）", tags: ["tool"], url: null });
  expect(useEvent({ tool: "search", query: "x" }, true)).toEqual({ kind: "web", text: "「x」を検索（失敗）", tags: ["web"], url: null });
});
