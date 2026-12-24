import { expect, test } from "bun:test";
import { commandHead, type GitAction, gitActions, gitOps, readCommands, repoName, scanMerges, singleMerge, workItem, workTargets } from "../src/transcript/github.ts";
import { BUNDLED_RULES, loadRules, prepareRules, ruleEvents } from "../src/filter/rules.ts";

/** 読めたところまでの単純なコマンドの語。 */
const simpleCommands = (command: string) => readCommands(command).commands.map((c) => c.words);

// GitHub への操作のルール（付いてくるルールの、kind が github のもの）で検出した記録。人格のリポジトリは example/den
const rules = loadRules(BUNDLED_RULES, null);
const context = { own: "example/den", repos: [{ name: "dotfiles", full: "example/dotfiles", path: "/p/dotfiles" }] };
const github = (command: string, output = "") => ruleEvents(command, output, rules, context).filter((event) => event.kind === "github");
const texts = (command: string, output = "") => github(command, output).map((event) => event.text);

test("コマンドを単純なコマンドに分け、引用符・ヒアドキュメントの内容は区切りにしない。置き換えの中は別のコマンドとして先に並べる", () => {
  const command = [
    `cd /p/a && gh issue create --title "git push の話" --body "$(cat <<'EOF'`,
    "本文で git push と書いた; && gh pr merge 1",
    `"引用符" も ) も書く`,
    "EOF",
    `)" 2>&1 | tail -1`,
    "git push # git push --force",
    "n=$(gh issue create --title t --body b) && echo `git rev-parse HEAD`",
  ].join("\n");
  expect(simpleCommands(command)).toEqual([
    ["cd", "/p/a"],
    ["cat"],
    ["gh", "issue", "create", "--title", "git push の話", "--body", ""],
    ["tail", "-1"],
    ["git", "push"],
    ["gh", "issue", "create", "--title", "t", "--body", "b"],
    ["n="],
    ["git", "rev-parse", "HEAD"],
    ["echo", ""],
  ]);
});

test("gh と git の操作を検出し、本文の中の操作は検出しない", () => {
  expect(texts(`gh pr create --title t --body "git push --force して gh pr merge 3"`, "https://github.com/example/den/pull/1")).toEqual(["PR #1 を作成"]);
  expect(github("git -C /p/dotfiles push && GH_HOST=github.com gh pr merge 85 --squash -R example/dotfiles")).toEqual([
    { text: "dotfiles に push", tags: ["github"], url: "https://github.com/example/dotfiles", rule: "push", kind: "github" },
    { text: "PR dotfiles#85 をマージ", tags: ["github", "important"], url: "https://github.com/example/dotfiles/pull/85", rule: "pr-merge", kind: "github" },
  ]);
  expect(texts("git -C /p/a push")).toEqual(["push"]);
  expect(github("gh pr merge https://github.com/o/x/pull/9 --merge")).toMatchObject([{ text: "PR o/x#9 をマージ", url: "https://github.com/o/x/pull/9" }]);
  expect(github("gh pr merge --squash")).toMatchObject([{ text: "PR をマージ", url: null }]);
  expect(texts("gh pr merge 2>&1 > out.txt")).toEqual(["PR をマージ"]);
  expect(texts("gh pr merge 3 --auto")).toEqual([]);
  expect(texts("gh pr view 3 && git status && echo git push")).toEqual([]);
  expect(texts("gh issue create --body-file - <<'EOF'\ngit push --force\nEOF\ngit push", "https://github.com/example/den/issues/3")).toEqual(["issue #3 を作成", "push"]);
  expect(texts(`n=$(gh issue create --title t --body "b") && gh issue comment "$n" --body c`, "https://github.com/example/den/issues/3")).toEqual(["issue #3 を作成", "issue にコメント"]);
});

test("push の送り先のブランチをコマンドの引数から取る。削除は push ではなく、消したとして出す", () => {
  expect(texts("git push -u origin fix/84")).toEqual(["fix/84 に push"]);
  expect(texts("git push origin HEAD:refs/heads/main")).toEqual(["main に push"]);
  expect(texts("git push origin HEAD")).toEqual(["push"]);
  expect(texts("git push -o ci.skip origin a b")).toEqual(["a に push", "b に push"]);
  expect(texts("git push origin --delete x")).toEqual(["x を消した（push）"]);
  expect(texts("git push origin :x")).toEqual(["x を消した（push）"]);
});

test("強制 push は --force、-f、--force-with-lease、+ の参照で見分ける", () => {
  for (const command of ["git push --force", "git push -f origin", "git push -uf", "git push --force-with-lease", "git push --force-with-lease=x:abc"]) {
    expect({ command, events: github(command) }).toEqual({ command, events: [{ text: "強制 push", tags: ["github", "shell", "danger"], url: "https://github.com/example/den", rule: "push-force", kind: "github" }] });
  }
  expect(texts("git push origin +x")).toEqual(["x に強制 push"]);
  expect(texts("git push -u origin")).toEqual(["push"]);
});

test("issue・PR・マージの番号とリポジトリを結果の文から決め、決まらないものは出さない", () => {
  const output = ["https://github.com/example/den/issues/84", "Warning: 1 uncommitted change", "https://github.com/example/den/pull/85"].join("\n");
  expect(texts("gh issue create && gh pr create && gh issue create", output)).toEqual(["issue #84 を作成", "PR #85 を作成"]);
  expect(github("gh pr merge", "✓ Merged pull request example/den#87 (タイトル)")).toMatchObject([{ text: "PR #87 をマージ", url: "https://github.com/example/den/pull/87" }]);
});

test("push は To の行があれば、続く <ブランチ> -> <ブランチ> の行から送り先を取る", () => {
  const output = [
    "To github.com:example/den.git",
    " * [new branch]      fix/84 -> fix/84",
    "   a6d7230..134a78c  main -> main",
    "To https://gitlab.com/o/r.git",
    "   a6d7230..134a78c  main -> main",
  ].join("\n");
  expect(github("git push origin x", output)).toMatchObject([
    { text: "fix/84 に push", url: "https://github.com/example/den/tree/fix/84" },
    { text: "main に push", url: "https://github.com/example/den/tree/main" },
  ]);
  expect(github("git push", "To github.com:o/r.git\n + 1234abc...5678def x -> x (forced update)")).toMatchObject([{ text: "o/r の x に強制 push", tags: ["github", "shell", "danger"] }]);
  // 1 つのコマンドの push の結果はまとめて出るので、まとめて 1 回だけ読む
  expect(texts("git push && git push origin y", "To github.com:example/den.git\n   a6d7230..134a78c  main -> main")).toEqual(["main に push"]);
});

test("push の結果が空や remote: の行だけでも、失敗の文がなければ push したとみなす", () => {
  // 結果が空。ブランチはコマンドの引数から
  expect(texts("git push -u origin fix/84")).toEqual(["fix/84 に push"]);
  // 引数にもなければブランチなし。-C のパスのリポジトリ
  expect(github("git -C /p/dotfiles push")).toMatchObject([{ text: "dotfiles に push", url: "https://github.com/example/dotfiles" }]);
  // remote: の行だけ。ブランチとリポジトリを remote: の行から
  const remote = [
    "remote: ",
    "remote: Create a pull request for 'fix/88' on GitHub by visiting:        ",
    "remote:      https://github.com/example/den/pull/new/fix/88        ",
    "remote: ",
  ].join("\n");
  expect(github("git push", remote)).toMatchObject([{ text: "fix/88 に push", url: "https://github.com/example/den/tree/fix/88" }]);
  // 拒否、error:、fatal:、変化なしは出さない
  for (const output of [" ! [rejected]        x -> x (fetch first)", "error: failed to push some refs", "fatal: The current branch x has no upstream branch.", "Everything up-to-date"]) {
    expect(texts("git push origin x", output)).toEqual([]);
  }
});

test("singleMerge: gh pr merge 1 つだけのコマンドか。つなぐ・パイプ・振り向け・置き換え・代入・ラッパー・変数があれば false", () => {
  for (const command of [
    "gh pr merge 85 -R owner/repo --merge",
    "gh pr merge",
    "  gh pr merge 85 --squash\n",
    "gh pr --repo o/a merge 85",
    "gh pr merge 85 \\\n  --merge",
    "gh pr merge 85 --subject 'a && b'",
    "gh pr merge 85 -m -s -r --merge --squash --rebase",
    "gh pr merge 85 -t x -b y --body y --match-head-commit abc",
    "gh pr merge 85 --repo=o/a --subject=x --body=y --match-head-commit=abc",
  ]) {
    expect({ command, single: singleMerge(command) }).toEqual({ command, single: true });
  }
  for (const command of [
    "gh pr merge 85 -R owner/repo && echo ok",
    "gh pr merge 85; echo ok",
    "gh pr merge 85 | cat",
    "gh pr merge 85 > out.txt",
    "gh pr merge 85 2>&1",
    "gh pr merge 85 < /dev/null",
    "gh pr merge 85 &",
    "(gh pr merge 85)",
    "gh pr merge $(echo 85)",
    "gh pr merge $N",
    "gh pr merge 85 --subject \"$T\"",
    "GH_REPO=o/b gh pr merge 3",
    "env gh pr merge 85",
    "timeout 30 gh pr merge 85",
    "/usr/bin/gh pr merge 85",
    "if true; then gh pr merge 3; fi",
    "gh pr merge 85 # x",
    "gh pr merge 85 --disable-auto",
    "gh pr view 85",
    "gh pr merge 85 '",
    // 決まった一覧にないオプション
    "gh pr merge 85 --body-file body.md",
    "gh pr merge 85 --body-file=body.md",
    "gh pr merge 85 -F body.md",
    "gh pr merge 85 --admin",
    "gh pr merge 85 --squash --admin",
    "gh pr merge 85 --delete-branch",
    "gh pr merge 85 --squash -d",
    "gh pr merge 85 --auto",
    "gh pr merge 85 --auto --squash",
    "gh pr merge 85 --unknown",
    "gh pr merge 85 -x",
    "gh pr merge 85 -sd",
    "gh pr merge 85 -Ro/a",
    "gh pr merge 85 --merge=true",
    "gh pr merge 85 -- 86",
    "gh pr merge 85 --subject",
  ]) {
    expect({ command, single: singleMerge(command) }).toEqual({ command, single: false });
  }
});

test("マージ権で見るマージは、自動マージの予約も含め、取り消しは含めない。記録のルールは予約を検出しない", () => {
  const call = (repo: string | null, number: number | null, branch: string | null = null) => ({ repo, explicit: repo !== null, number, branch });
  expect(scanMerges("git status && gh pr merge 85 --auto --squash")).toEqual({ merges: [call(null, 85)], unclear: false, variable: false, moved: false });
  expect(scanMerges("gh pr merge 85 --disable-auto").merges).toEqual([]);
  expect(scanMerges("echo 'gh pr merge 1' && gh pr merge -R o/b").merges).toEqual([call("o/b", null)]);
  expect(scanMerges("gh pr view 85")).toEqual({ merges: [], unclear: false, variable: false, moved: false });
  // 2 つ目以降のコマンドでも、記録のルールは予約をマージとみなさない
  expect(texts("git status && gh pr merge 85 --auto")).toEqual([]);
});

test("マージ権で見るマージは、ブランチの名前、gh pr -R、GH_REPO、URL を読み、読めない形と cd をフラグにする", () => {
  expect(scanMerges("gh pr merge fix/85 --squash").merges).toEqual([{ repo: null, explicit: false, number: null, branch: "fix/85" }]);
  expect(scanMerges("gh pr -R o/b merge 3").merges).toEqual([{ repo: "o/b", explicit: true, number: 3, branch: null }]);
  expect(scanMerges("gh pr --repo=https://github.com/o/b merge 3").merges[0]!.repo).toBe("o/b");
  expect(scanMerges("GH_REPO=o/b gh pr merge 3").merges[0]!.repo).toBe("o/b");
  expect(scanMerges("env GH_REPO=o/b gh pr merge 3").merges[0]!.repo).toBe("o/b");
  expect(scanMerges("gh pr merge https://github.com/o/b/pull/3 -R o/c").merges[0]).toEqual({ repo: "o/b", explicit: true, number: 3, branch: null });
  expect(scanMerges("timeout --signal KILL 10 gh pr merge 3").merges).toHaveLength(1);
  for (const command of ["xargs gh pr merge", "sudo gh pr merge 3", "sh -c 'gh pr merge 3'", "gh pr --web merge 3", "gh api graphql -f query='mutation { mergePullRequest }'"]) {
    expect(scanMerges(command)).toMatchObject({ merges: [], unclear: true });
  }
  expect(scanMerges("cd ../b && gh pr merge 3").moved).toBe(true);
  expect(scanMerges("git -C ../b status; gh pr merge 3").moved).toBe(true);
  expect(scanMerges("git status; gh pr merge 3").moved).toBe(false);
  expect(scanMerges("git commit -m 'gh pr merge を止める'")).toEqual({ merges: [], unclear: false, variable: false, moved: false });
});

test("gh api は、マージするミューテーションか、/merge・/merges で終わるパスがあるときだけ止める", () => {
  for (const command of [
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { mergeBranch(input: {base: \"main\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    "gh api -X PUT repos/o/b/pulls/3/merge",
    "gh api repos/o/b/pulls/3/merge",
    "gh api -X PUT 'repos/o/b/pulls/3/merge?merge_method=squash'",
    "gh api repos/o/b/merges -f base=main",
    // ラッパーの中は、読むだけでも止める
    "sudo gh api repos/o/b/pulls/3 --jq .merged_at",
    "sh -c 'gh api repos/o/b/pulls/3 --jq .merged_at'",
  ]) {
    expect({ command, scan: scanMerges(command) }).toMatchObject({ command, scan: { merges: [], unclear: true } });
  }
  for (const command of [
    "gh api graphql -f query='{ repository(owner: \"o\", name: \"b\") { pullRequests(states:[MERGED], first: 5) { nodes { mergedAt } } } }'",
    "gh api graphql -f query='{ repository(owner: \"o\", name: \"b\") { merged:pullRequests(states: MERGED) { totalCount } } }'",
    "gh api repos/o/b/pulls/3 --jq .merged_at",
  ]) {
    expect({ command, scan: scanMerges(command) }).toMatchObject({ command, scan: { merges: [], unclear: false } });
  }
});

test("マージ権で見るマージは、-R・GH_REPO・PR の番号やブランチに $ を含むものを、変数を含む読めない形にする", () => {
  for (const command of [
    // 実際に止めたコマンド
    "R=example/shop-shield-module; gh pr merge 10 -R $R --merge",
    "gh pr merge 10 --repo=${R}",
    "gh -R$R pr merge 10",
    "GH_REPO=$R gh pr merge 10",
    "env GH_REPO=\"$R\" gh pr merge 10",
    "gh pr merge $N -R o/a",
    'gh pr merge "$BRANCH"',
    "gh pr merge $(gh pr list --json number -q '.[0].number') -R o/a",
    "gh pr merge `cat n`",
    "gh pr merge 10 -R $(cat repo)",
  ]) {
    expect(scanMerges(command)).toMatchObject({ merges: [], unclear: true, variable: true });
  }
  // 引数の文や、使われない GH_REPO の $ は見ない
  expect(scanMerges('gh pr merge 10 -R o/a --subject "$TITLE"')).toMatchObject({ merges: [{ repo: "o/a", number: 10 }], unclear: false, variable: false });
  expect(scanMerges("GH_REPO=$R gh pr merge 10 -R o/a")).toMatchObject({ merges: [{ repo: "o/a", number: 10 }], unclear: false });
  // ほかの読めない形は変数のフラグを立てない
  expect(scanMerges("sh -c 'gh pr merge 3'")).toMatchObject({ unclear: true, variable: false });
  // gitOps の読み方は変えない（置き換えは語に入れない）
  expect(simpleCommands("git push origin $(git branch --show-current)")[1]).toEqual(["git", "push", "origin", ""]);
});

test("ヒアストリング（<<<）は振り向けとして読み飛ばし、止まらない", () => {
  expect(simpleCommands('gh issue list <<< "x"')).toEqual([["gh", "issue", "list"]]);
  expect(simpleCommands("grep a <<<$v; gh pr merge 3")).toEqual([["grep", "a"], ["gh", "pr", "merge", "3"]]);
  expect(simpleCommands("cat <<< 'a b' | gh pr view 3")).toEqual([["cat"], ["gh", "pr", "view", "3"]]);
  expect(workTargets('gh issue list <<< "x"')).toEqual([]);
  // 終わりの <<< と、語の途中の <
  expect(simpleCommands("echo <<<")).toEqual([["echo"]]);
  expect(simpleCommands("a<<<b c")).toEqual([["a", "c"]]);
});

test("ヒアストリング・算術式・入れ子・引用符・コメント・case・ヒアドキュメントの後ろの gh pr merge を読む", () => {
  const lt = (n: number) => "<".repeat(n);
  const five = [{ repo: null, explicit: false, number: 5, branch: null }];
  for (const command of [
    `cat ${lt(3)} x; gh pr merge 5`,
    `n=$((1 ${lt(2)} 2))\ngh pr merge 5`,
    `n=$((1${lt(2)}))\n\ngh pr merge 5`,
    `(( n = 1 ${lt(2)} 3 ))\ngh pr merge 5`,
    `for ((i=1; i${lt(1)}=8; i${lt(2)}=1)); do gh pr merge 5; done`,
    "((gh pr merge 5 2>&1) || true)",
    "echo `echo 'a\\'; gh pr merge 5`",
    'g"h" pr mer"ge" 5',
    "x=$(echo a # see (a)\ngh pr merge 5)",
    "x=$(case $y in a) gh pr merge 5;; esac)",
    // ヒアドキュメントの内容は読まない
    `cat ${lt(2)}EOF\ngh pr merge 9\nEOF\ngh pr merge 5`,
    // 終わりの区切りの中も読まない
    `cat ${lt(2)}$(gh pr merge 3)\nx\n$(gh pr merge 3)\ngh pr merge 5`,
  ]) {
    expect({ command, scan: scanMerges(command) }).toEqual({ command, scan: { merges: five, unclear: false, variable: false, moved: false } });
  }
});

test("読み切れないコマンドは、マージ権では gh と merge があれば止め、問い合わせ直しは頼む", () => {
  for (const command of ["gh pr merge 5 'x", "gh pr merge $(echo", `gh pr merge 5 # ${"a".repeat(1 << 18)}`]) {
    expect(readCommands(command).readable).toBe(false);
    expect(scanMerges(command)).toMatchObject({ unclear: true });
    expect(workTargets(command)).toEqual([{ repo: null, path: null }]);
  }
  expect(scanMerges("echo 'x")).toMatchObject({ merges: [], unclear: false });
  // gh は 1 語のときだけ（引用符を外した字で）
  expect(scanMerges('cd ~/github/x && git merge main && echo "x')).toMatchObject({ merges: [], unclear: false });
  expect(scanMerges('echo "x" && g"h" pr status && git merge main && echo "x')).toMatchObject({ merges: [], unclear: true });
});

test("読み切れないコマンドも、読めた分はいつもどおりに読む", () => {
  // 引用符で分けた名前のマージを検出し、そのうえで止める
  expect(scanMerges("g\"h\" pr mer\"ge\" 5\necho '")).toEqual({ merges: [{ repo: null, explicit: false, number: 5, branch: null }], unclear: true, variable: false, moved: false });
  // 読めた分の先と、走らせた場所
  expect(workTargets("gh pr comment 3 -R o/b -b x\necho '")).toEqual([{ repo: "o/b", path: null }, { repo: null, path: null }]);
});

test("終わりの区切りを引用符で囲まないヒアドキュメントは、内容の置き換えだけを読む。囲んだ区切りなら内容を読まない", () => {
  const lt = "<".repeat(2);
  expect(scanMerges(`cat ${lt}EOF\nx $(gh pr merge 5) y\nEOF`).merges).toEqual([{ repo: null, explicit: false, number: 5, branch: null }]);
  expect(scanMerges(`cat ${lt}EOF\ngh pr merge 9\nEOF`).merges).toEqual([]);
  for (const delimiter of ["'EOF'", '"EOF"', "\\EOF"]) {
    expect(scanMerges(`cat ${lt}${delimiter}\n$(gh pr merge 5)\nEOF`)).toMatchObject({ merges: [], unclear: false });
  }
});

test("頭の代入（x+=1・a[0]=1）は構文木から読み、コマンドの名前と取り違えない", () => {
  for (const command of ["x+=1 gh pr merge 5", "a[0]=1 gh pr merge 5"]) {
    expect({ command, merges: scanMerges(command).merges }).toEqual({ command, merges: [{ repo: null, explicit: false, number: 5, branch: null }] });
  }
  expect(texts("x+=1 git push")).toEqual(["push"]);
  expect(workTargets("a[0]=1 gh issue create -t t -b b")).toEqual([{ repo: null, path: null }]);
  // 代入でない語（コマンドの名前）は代入として飛ばさない
  expect(scanMerges("'x=1' gh pr merge 5").merges).toEqual([]);
});

test("コマンドの中の文字列を読み直しても、外のコマンドの読んだ結果は残す", () => {
  const command = "bash -c 'sudo ls' && gh pr create --fill";
  const first = readCommands(command);
  prepareRules(command, rules);
  expect(readCommands(command)).toBe(first);
});

/** 本文かタイトルを書き換えた PR の編集。 */
const pullEdit = (repo: string | null, number: number): GitAction => ({ action: "edit", kind: "pull", repo, number });

test("本文かタイトルを書き換える gh pr edit を検出し、番号がなければ結果の URL から取る", () => {
  expect(gitOps("gh pr edit 85 --body 'Closes #90'")).toEqual([{ op: "edit", kind: "pull", repo: null, number: 85, text: true, hidden: false }]);
  expect(gitOps("gh pr edit --body-file b.md -R o/b")).toEqual([{ op: "edit", kind: "pull", repo: "o/b", number: null, text: true, hidden: false }]);
  expect(gitActions(gitOps("gh pr edit --title t"), "https://github.com/o/a/pull/86\n")).toEqual([pullEdit("o/a", 86)]);
  expect(gitActions(gitOps("gh pr edit 85 -b x"), "https://github.com/o/a/pull/85\n")).toEqual([pullEdit("o/a", 85)]);
  expect(gitActions(gitOps("gh pr edit --title t"), "")).toEqual([]);
  // 同じコマンドの PR の作成の URL は、編集に当てない
  expect(gitActions(gitOps("gh pr create --fill && gh pr edit --title t"), "https://github.com/o/a/pull/86\nhttps://github.com/o/a/pull/87\n")).toEqual([pullEdit("o/a", 87)]);
  expect(gitOps("gh pr create --fill")).toEqual([]);
  // 本文もタイトルも書き換えない編集だけなら出さない。`=` でつないだ形と、画像を貼る --attach は書き換えに数える
  expect(gitOps("gh pr edit 5 --add-label x --base main")).toEqual([]);
  expect(gitActions(gitOps("gh pr edit 5 --title=t"), "")).toEqual([pullEdit(null, 5)]);
  expect(gitActions(gitOps("gh pr edit 5 --attach 'a.png#図'"), "")).toEqual([pullEdit(null, 5)]);
  // 頭の GH_REPO= はリポジトリ。-R が後なら -R
  expect(gitActions(gitOps("GH_REPO=o/b gh pr edit 5 -b x"), "")).toEqual([pullEdit("o/b", 5)]);
  expect(gitActions(gitOps("GH_REPO=o/b gh pr edit 5 -R o/c -b x"), "")).toEqual([pullEdit("o/c", 5)]);
});

test("本文かタイトルを書き換える gh issue edit は、指した番号（URL ならそのリポジトリ）を取る", () => {
  const issueEdit = (repo: string | null, number: number): GitAction => ({ action: "edit", kind: "issue", repo, number });
  expect(gitActions(gitOps("gh issue edit 12 --body-file b.md"), "https://github.com/o/a/issues/12\n")).toEqual([issueEdit(null, 12)]);
  expect(gitActions(gitOps("gh issue edit 3 4 -R o/b -t t"), "")).toEqual([issueEdit("o/b", 3), issueEdit("o/b", 4)]);
  expect(gitActions(gitOps("gh issue edit https://github.com/o/c/issues/7 -b x"), "")).toEqual([issueEdit("o/c", 7)]);
  // 本文の値（URL や番号）は対象にしない
  expect(gitActions(gitOps("gh issue edit 8 --body 'see https://github.com/o/z/issues/9 and 10'"), "")).toEqual([issueEdit(null, 8)]);
  // ラベルだけの編集と、番号のない編集は出さない
  expect(gitOps("gh issue edit 8 --add-label bug")).toEqual([]);
  expect(gitActions(gitOps("gh issue edit --title t"), "")).toEqual([]);
  // issue の編集の URL は、同じコマンドの PR の編集に当てない
  expect(gitActions(gitOps("gh issue edit 8 -b x && gh pr edit -b y"), "https://github.com/o/a/issues/8\nhttps://github.com/o/a/pull/9\n")).toEqual([issueEdit(null, 8), pullEdit("o/a", 9)]);
});

test("gh pr edit への URL の当て方はコマンドのルール（created-url）に合わせる", () => {
  const pull = (n: number) => `https://github.com/o/a/pull/${n}`;
  // 標準出力を振り向けた段の URL は結果に出ないので、並びを進めない
  expect(gitOps("gh pr create --fill >/dev/null && gh pr edit --title t")).toEqual([
    { op: "pr", hidden: true },
    { op: "edit", kind: "pull", repo: null, number: null, text: true, hidden: false },
  ]);
  expect(gitActions(gitOps("gh pr create --fill >/dev/null && gh pr edit --title t"), `${pull(87)}\n`)).toEqual([pullEdit("o/a", 87)]);
  expect(gitActions(gitOps("gh pr edit --title t >/dev/null && gh pr create --fill"), `${pull(88)}\n`)).toEqual([]);
  // 番号を指した段は、その番号の URL だけを取る（順が逆でも）
  expect(gitActions(gitOps("gh pr edit 5 -b x && gh pr create"), `${pull(5)}\n${pull(6)}\n`)).toEqual([pullEdit("o/a", 5)]);
  expect(gitActions(gitOps("gh pr edit 5 -b x && gh pr create"), `${pull(6)}\n${pull(5)}\n`)).toEqual([pullEdit("o/a", 5)]);
  // 本文を書き換えない編集も、自分の URL を取って並びを進める
  expect(gitActions(gitOps("gh pr edit --add-label x && gh pr edit --title t"), `${pull(5)}\n${pull(6)}\n`)).toEqual([pullEdit("o/a", 6)]);
  // 合う URL がなければ並びを進めず、次の段が取る
  expect(gitActions(gitOps("gh pr edit 5 -b x && gh pr edit --title t"), `${pull(9)}\n`)).toEqual([pullEdit(null, 5), pullEdit("o/a", 9)]);
  // リポジトリが分かれば、そのリポジトリの URL だけを取る
  expect(gitActions(gitOps("gh pr edit 5 -R o/b -b x && gh pr edit --title t"), `${pull(5)}\nhttps://github.com/o/b/pull/5\n`)).toEqual([pullEdit("o/b", 5), pullEdit("o/a", 5)]);
  // 振り向けた番号つきの段は番号で覚え、並びは進めない
  expect(gitActions(gitOps("gh pr edit 5 -b x >/dev/null && gh pr edit --title t"), `${pull(5)}\n`)).toEqual([pullEdit(null, 5), pullEdit("o/a", 5)]);
  // `gh pr new` は `gh pr create` の別名
  expect(gitOps("gh pr new --fill >/dev/null && gh pr edit --title t")[0]).toEqual({ op: "pr", hidden: true });
  expect(gitActions(gitOps("gh pr new --fill && gh pr edit --title t"), `${pull(86)}\n${pull(87)}\n`)).toEqual([pullEdit("o/a", 87)]);
  // -R の値が変数ならリポジトリは分からない扱いにし、番号の URL に当てる
  expect(gitOps('gh pr edit 5 -R "$R" -b x')).toEqual([{ op: "edit", kind: "pull", repo: null, number: 5, text: true, hidden: false }]);
  expect(gitOps('gh pr edit 5 --repo="$O/r" -b x')).toEqual([{ op: "edit", kind: "pull", repo: null, number: 5, text: true, hidden: false }]);
  expect(gitActions(gitOps('gh pr edit 5 -R "$R" -b x'), `${pull(5)}\n`)).toEqual([pullEdit("o/a", 5)]);
  // 標準エラーだけを振り向けた段は、並びを進める
  expect(gitActions(gitOps("gh pr create --fill 2>/dev/null && gh pr edit --title t"), `${pull(86)}\n${pull(87)}\n`)).toEqual([pullEdit("o/a", 87)]);
});

test("頭の代入・time・読める前置きを共通の読み方で飛ばす。マージ権では env のオプションを読めない形にする", () => {
  expect(commandHead(["A=1", "env", "B=2", "gh", "pr"], 0, undefined, 1)).toMatchObject({ at: 3, assignments: ["A=1", "B=2"], query: false });
  // 頭の代入は渡された数だけ。env の後ろの NAME=value は代入
  expect(commandHead(["x=1", "gh"]).at).toBe(0);
  expect(commandHead(["env", "x+=1", "gh"]).at).toBe(2);
  expect(commandHead(["timeout", "-s", "KILL", "30", "gh"])).toMatchObject({ at: 4 });
  expect(commandHead(["command", "-v", "gh"])).toMatchObject({ at: 3, query: true });
  expect(commandHead(["env", "-u", "X", "gh"]).optioned.has("env")).toBe(true);
  // マージ権の判定で読まない前置きは飛ばさない
  expect(commandHead(["nice", "-n", "5", "gh"]).at).toBe(0);
  expect(texts("if true; then gh pr create --title t; fi", "https://github.com/example/den/pull/1")).toEqual(["PR #1 を作成"]);
  expect(texts("command -v gh")).toEqual([]);
  expect(scanMerges("if true; then gh pr merge 3 -R o/b; fi").merges).toEqual([{ repo: "o/b", explicit: true, number: 3, branch: null }]);
  expect(scanMerges("env -u X gh pr merge 85").unclear).toBe(true);
  expect(scanMerges("env GH_REPO=o/b gh pr merge 3").merges).toEqual([{ repo: "o/b", explicit: true, number: 3, branch: null }]);
});

test("issue と PR を変えうるコマンドの、問い合わせ直す先を読む", () => {
  const here = { repo: null, path: null };
  expect(workTargets("gh issue create --title t --body b")).toEqual([here]);
  expect(workTargets("gh pr edit 3 --body 'Closes #90'")).toEqual([here]);
  expect(workTargets("gh pr merge 3 --squash && gh issue close 90")).toEqual([here]);
  expect(workTargets("git push -u origin fix/1")).toEqual([here]);
  expect(workTargets("git -C ~/repos/dotfiles push")).toEqual([{ repo: null, path: "~/repos/dotfiles" }]);
  // リポジトリは -R・--repo・GH_REPO・URL・gh api のパスから取る
  expect(workTargets("gh pr comment 3 -R Example/Dotfiles -b x")).toEqual([{ repo: "Example/Dotfiles", path: null }]);
  expect(workTargets("gh --repo=https://github.com/o/b issue create -t t -b b")).toEqual([{ repo: "o/b", path: null }]);
  expect(workTargets("GH_REPO=o/b gh issue edit 1 --add-label x")).toEqual([{ repo: "o/b", path: null }]);
  expect(workTargets("gh pr close https://github.com/o/c/pull/8")).toEqual([{ repo: "o/c", path: null }]);
  expect(workTargets("gh api -X POST repos/o/d/issues/1/comments -f body=x")).toEqual([{ repo: "o/d", path: null }]);
  expect(workTargets("gh api graphql -f query=x")).toEqual([here]);
  expect(workTargets("gh api --method=PATCH repos/o/d/issues/1")).toEqual([{ repo: "o/d", path: null }]);
  expect(workTargets("gh api -XDELETE repos/o/d/issues/1/labels/x")).toEqual([{ repo: "o/d", path: null }]);
  expect(workTargets("gh api repos/o/d/issues/1 --input body.json")).toEqual([{ repo: "o/d", path: null }]);
  // gh api の GET（-X も送る値もない、-X GET）は読むだけ
  expect(workTargets("gh api repos/o/d/pulls --paginate --jq '.[].number'")).toEqual([]);
  expect(workTargets("gh api -X GET repos/o/d/issues -H 'Accept: x'")).toEqual([]);
  // URL はオプションの値（本文・タイトル）から取らない
  expect(workTargets("gh pr comment 3 --body https://github.com/o/x/pull/1")).toEqual([here]);
  expect(workTargets("gh issue create -t https://github.com/o/x/issues/1 -b x")).toEqual([here]);
  expect(workTargets("gh pr edit --title t https://github.com/o/c/pull/8")).toEqual([{ repo: "o/c", path: null }]);
  // 変数のリポジトリは読めないので、走らせた場所のリポジトリにする
  expect(workTargets("gh pr edit 3 -R $R --add-label x")).toEqual([here]);
  // 同じ先は 1 つにまとめる
  expect(workTargets("git push && gh pr create --fill && gh pr edit -R o/b 1 -b x && gh issue close 2 -R O/B")).toEqual([here, { repo: "o/b", path: null }]);
  // 読むだけのサブコマンド、ほかのコマンド、引用符やヒアドキュメントの中は除く
  for (const command of ["gh pr view 3", "gh pr list --state all", "gh issue status", "gh pr diff", "gh pr checks 3", "gh pr", "gh repo view", "gh auth status", "git status", "git pull --rebase", "echo 'gh pr create'", "cat <<'EOF'\ngit push\nEOF"]) {
    expect(workTargets(command)).toEqual([]);
  }
});

test("workItem は issue・PR の URL のリポジトリと番号を読む。番号の後ろは #… だけを許す", () => {
  expect(workItem("https://github.com/o/a/pull/85")).toEqual({ repo: "o/a", number: 85 });
  expect(workItem("https://github.com/O/A.b/issues/84")).toEqual({ repo: "O/A.b", number: 84 });
  expect(workItem("https://github.com/o/a/issues/84#issuecomment-123")).toEqual({ repo: "o/a", number: 84 });
  expect(workItem("https://github.com/o/a/pull/85#discussion_r1")).toEqual({ repo: "o/a", number: 85 });
  for (const url of ["https://github.com/o/a/tree/fix/84", "https://github.com/o/a", "https://github.com/o/a/pull/85/files", "https://github.com/o/a/pull/85x", "https://github.com/o/a/pull/0", "http://github.com/o/a/pull/85", "https://github.com/o/a/pull/new/fix/84"]) {
    expect(workItem(url)).toBeNull();
  }
});

test("repoName は owner/repo・host/owner/repo・URL・SSH の形（git@host:owner/repo、ユーザ名のない host:owner/repo）を owner/repo にする", () => {
  for (const value of [
    "cognitom/polar",
    "github.com/cognitom/polar",
    "https://github.com/cognitom/polar",
    "https://github.com/cognitom/polar.git",
    "git@github.com:cognitom/polar",
    "git@github.com:cognitom/polar.git",
    "github.com:cognitom/polar",
    "gh-work:cognitom/polar",
    "ssh://git@github.com/cognitom/polar.git",
  ]) {
    expect(repoName(value)).toBe("cognitom/polar");
  }
  expect(repoName("polar")).toBe("polar");
});

test("コマンドフィルターの via = \"repo-name\" は、SSH の形の clone の URL からも owner/repo を取る", () => {
  const source = '[[rule]]\nid = "clone-name"\nkind = "command"\nunwrap = "elevated"\ntext = ["{name} を clone した"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "git"\nsub = ["clone"]\n[rule.take]\nname = [{ arg = 1, via = "repo-name" }]\n';
  const set = loadRules(BUNDLED_RULES, { source, path: "/x/filter.toml" });
  expect(set.problems).toEqual([]);
  // 標準フィルターの :clone も同じ文を出すので、利用者のルールの記録だけを見る
  const texts = (command: string) => ruleEvents(command, "", set, set.context).filter((event) => event.rule === "clone-name").map((event) => event.text);
  expect(texts("git clone git@github.com:cognitom/polar")).toEqual(["cognitom/polar を clone した"]);
  expect(texts("git clone git@github.com:cognitom/polar.git")).toEqual(["cognitom/polar を clone した"]);
  expect(texts("git clone https://github.com/cognitom/polar")).toEqual(["cognitom/polar を clone した"]);
});
