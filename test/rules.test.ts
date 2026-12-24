import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecResult, PrintExec } from "../src/claude/claude.ts";
import { doctor, type DoctorOptions } from "../src/maintenance/doctor.ts";
import { filterPath } from "../src/filter/filter-files.ts";
import { buildRules, collectHelp, contextSource, excerptOf, runHelp, splitItems, tomlOf, unwrapSource, withWrappers } from "../src/filter/rules-build.ts";
import { BUNDLED_EXAMPLES, checkAll, rulesTable, runRules } from "../src/filter/rules-cli.ts";
import { checkExamples, parseExamples } from "../src/filter/rules-md.ts";
import { BUNDLED_RULES, currentRules, finishRules, loadRules, parseOffList, partSpan, prepareRules, readRuleFile, renderMatch, ruleEvents } from "../src/filter/rules.ts";
import { TalkReader } from "../src/transcript/talk.ts";

const USER_MD = await Bun.file(join(import.meta.dir, "fixtures/filter-user.md")).text();
const USER_TOML = await Bun.file(join(import.meta.dir, "fixtures/filter-user.toml")).text();
const bundled = loadRules(BUNDLED_RULES, null);
const withUser = (source = USER_TOML) => loadRules(BUNDLED_RULES, { source, path: "/x/filter.toml" });
/** 検出した文。 */
const live = (set: ReturnType<typeof loadRules>, command: string, output = "") => ruleEvents(command, output, set, set.context).map((event) => event.text);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-rules-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("den filter --check: rules/filter.md のすべての例が、読む仕組みで合う", async () => {
  const { failures, count } = checkExamples(parseExamples(BUNDLED_EXAMPLES), bundled);
  expect(failures).toEqual([]);
  expect(count).toBeGreaterThan(200);
  expect(bundled.problems).toEqual([]);
  const out: string[] = [];
  expect(await runRules(["--check"], { configDir: dir, repoDir: dir, out: (text) => out.push(text), err: () => undefined })).toBe(0);
  expect(out.at(-1)).toMatch(/^標準フィルターの例 \d+ 件のうち、検証エラー 0 件$/);
});

test("例の一覧の見出し・マッチしない例・結果の引用を読む", () => {
  const list = parseExamples(USER_MD);
  expect(list.entries.map((entry) => [entry.id, entry.texts, entry.tags, entry.commands.map((item) => item.command), entry.negatives.map((item) => item.reason)])).toEqual([
    ["toolbox-run", ["toolbox でエージェントを起こした（cognitom/den#263）"], ["claude", "important"], ["toolbox run cognitom/den#263"], ["読むだけ"]],
    ["toolbox-config", ["toolbox の設定を変更（invite）"], ["shell"], ["toolbox invite cognitom/den"], []],
  ]);
  const merged = parseExamples(BUNDLED_EXAMPLES).entries.find((entry) => entry.id === "pr-merge" && entry.texts[0] === "PR #271 をマージ");
  expect(merged?.commands).toEqual([{ command: "gh pr merge --squash", output: "✓ Squashed and merged pull request cognitom/den#271", line: BUNDLED_EXAMPLES.split("\n").indexOf("gh pr merge --squash") }]);
  expect(parseExamples(BUNDLED_EXAMPLES).entries.find((entry) => entry.texts.length === 2)?.texts).toEqual(["su を実行", "sudo を実行"]);
  expect(list.problems).toEqual([]);
});

test("形に合わない記録の見出し（前の形の @<id> など）は読まずに問題にし、下の書き込みを前の記録に付けない。den filter --check は 1、den filter build は何も書き出さずに止まる", async () => {
  const bad = USER_MD.replaceAll("] :", "] @");
  const message = "記録の見出しは ### <記録のテキスト> [<タグ>] :<id> のフォーマットです";
  const old = parseExamples(bad);
  expect(old.entries).toEqual([]);
  expect(old.problems).toEqual([{ line: 9, message }, { line: 19, message }]);
  // 形に合わない見出しの下のコマンドとマッチしない例を、前の記録の例にしない
  const one = parseExamples(USER_MD.replace("] :toolbox-config", "] @toolbox-config"));
  expect(one.entries.map((entry) => [entry.id, entry.commands.length, entry.negatives.length])).toEqual([["toolbox-run", 1, 1]]);
  await Bun.write(join(dir, "filter.md"), bad);
  await Bun.write(join(dir, "filter.toml"), USER_TOML);
  const err: string[] = [];
  expect(await runRules(["--check"], { configDir: dir, repoDir: dir, out: () => undefined, err: (text) => err.push(text) })).toBe(1);
  expect(err).toEqual([`カスタムフィルターのフィルター定義: 9 行目: ${message}、19 行目: ${message}`]);
  // build は AI を呼ばず（呼べば投げる）、ルールのファイルを書き換えない
  err.length = 0;
  expect(await runRules(["build", "--user"], { configDir: dir, repoDir: dir, out: () => undefined, err: (text) => err.push(text), print: fakePrint([]).print, help: noHelp })).toBe(1);
  expect(err[0]).toContain(`9 行目: ${message}`);
  expect(err[0]).toContain("何も書き出していません");
  expect(await Bun.file(join(dir, "filter.toml")).text()).toBe(USER_TOML);
  expect(await Bun.file(join(dir, "filter.judge.jsonl")).exists()).toBe(false);
});

test("形に合わない #### の見出しと、### #### の後が半角の空白でない見出しは問題にし、下のマッチしない例を前の記録に付けない", () => {
  const heading = "記録の見出しは ### <記録のテキスト> [<タグ>] :<id> のフォーマットです";
  const sub = "#### の見出しは #### <記録のテキスト> [<タグ>] :<id>（オーバーライド）か #### ~ <理由>（マッチしない例）のフォーマットです";
  const md = [
    "## a",
    "### 元 [shell] :base",
    "```\nbase x\n```",
    "#### タグのない言い換え :no-tags", // 6
    "#### ~ 拾わない（付けない）",
    "```\nbase y\n```",
    "#### 前の形 [shell] @old", // 11
    "#### ~ 拾わない（付けない）",
    "####\t言い換え [shell] :tab", // 13
    "#### ~ 拾わない（付けない）",
    "###　全角の空白 [shell] :wide", // 15
    "#### ~ 拾わない（付けない）",
    "#### 言い換え [shell] :after-wide", // 17
    "### 次 [shell] :next",
    "#### ~ 次の拾わない例",
  ].join("\n");
  const list = parseExamples(md);
  expect(list.problems).toEqual([
    { line: 6, message: sub },
    { line: 11, message: sub },
    { line: 13, message: sub },
    { line: 15, message: heading },
    { line: 17, message: "オーバーライドの見出し（####）の上に、元の記録の見出し（###）がありません" },
  ]);
  // 形に合わない #### の下のマッチしない例とコマンドは、上の ### の記録に付けない
  expect(list.entries.map((entry) => [entry.id, entry.commands.map((item) => item.command), entry.negatives.map((item) => item.reason)])).toEqual([
    ["base", ["base x"], []],
    ["next", [], ["次の拾わない例"]],
  ]);
});

test("TOML の id と extends は、頭の : を外して読む。前の形の @ は外さない", () => {
  const source = [
    '[[rule]]\nid = ":toolbox-x"\ntext = ["x"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "toolbox"\nsub = ["x"]',
    '[[rule]]\nid = "push-x"\nextends = [":push", "push-force"]\nsuffix = "（x）"\n[[rule.when]]\ncommand = "git"\nhas = ["--x"]',
    '[[rule]]\nid = "@toolbox-y"\ntext = ["y"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "toolbox"\nsub = ["y"]',
  ].join("\n");
  const set = withUser(source);
  expect(set.byId.has("toolbox-x")).toBe(true);
  expect(set.byId.get("push-x")!.extends).toEqual(["push", "push-force"]);
  expect(set.byId.has("toolbox-y")).toBe(false);
});

test("外れた例は、見出しの文と出した文を並べて返す", () => {
  const broken = loadRules(BUNDLED_RULES.replace('text = ["{command} を実行"]', 'text = ["{command} を走らせた"]'), null);
  const { failures } = checkExamples(parseExamples(BUNDLED_EXAMPLES), broken);
  expect(failures.length).toBeGreaterThan(0);
  expect(failures[0]).toMatchObject({ id: "elevate", command: "sudo apt-get update", expected: ["sudo を実行"], actual: ["sudo を走らせた"], reason: "テキストが違います" });
});

test("### の下の #### の見出しは、上のルールを書き換えるルールの例。マッチしない例はすぐ上の記録に付く", () => {
  const list = parseExamples(BUNDLED_EXAMPLES);
  const of = (id: string) => list.entries.filter((entry) => entry.id === id).map((entry) => [entry.extends, entry.texts]);
  expect(of("create-assign")).toEqual([
    ["issue-create", ["issue #264 を作成（cognitom-bot にアサイン）"]],
    ["pr-create", ["PR #272 を作成（cognitom にアサイン）"]],
  ]);
  expect(of("push-force").map(([parent]) => parent)).toEqual(["push", "push", "push"]);
  expect(list.entries.filter((entry) => entry.extends === null).every((entry) => !["push-force", "assign", "edit-assign", "create-assign", "claude-wide-permissions"].includes(entry.id))).toBe(true);
  const md = ["## x", "", "#### 先 [shell] :a", "```", "x", "```", "", "### 元 [shell] :b", "```", "y", "```", "", "#### 言い換え [shell, danger] :c", "```", "y -f", "```", "", "#### ~ 読むだけ", "```", "y -n", "```"].join("\n");
  const parsed = parseExamples(md);
  expect(parsed.problems).toEqual([{ line: 3, message: "オーバーライドの見出し（####）の上に、元の記録の見出し（###）がありません" }]);
  expect(parsed.entries.map((entry) => [entry.id, entry.extends, entry.tags, entry.commands.map((item) => item.command), entry.negatives.map((item) => item.reason)])).toEqual([
    ["b", null, ["shell"], ["y"], []],
    ["c", "b", ["shell", "danger"], ["y -f"], ["読むだけ"]],
  ]);
});

test("build: 差分の例の一覧では、書き換えるルールの記録に、上の ### の見出しを添える", () => {
  const excerpt = excerptOf(BUNDLED_EXAMPLES, new Set(["create-assign"]));
  expect(excerpt.split("\n").filter((line) => line.startsWith("#"))).toEqual([
    "# 標準フィルターのフィルター定義",
    "## GitHub",
    "### issue #263 を作成 [github] :issue-create",
    "#### issue #264 を作成（cognitom-bot にアサイン） [github, important] :create-assign",
    "### PR #270 を作成 [github] :pr-create",
    "#### PR #272 を作成（cognitom にアサイン） [github, important] :create-assign",
  ]);
  expect(excerpt).not.toContain("gh issue view 263");
  expect(excerpt).toContain("gh pr create --fill -a cognitom");
  // 元の記録を作り直すときは、その下のオーバーライドの記録も渡す（ほかの元の下のものは渡さない）
  const base = excerptOf(BUNDLED_EXAMPLES, new Set(["issue-create"]));
  expect(base).toContain("#### issue #264 を作成（cognitom-bot にアサイン） [github, important] :create-assign\n```\ngh issue create -t x -F a.md --assignee cognitom-bot");
  expect(base).toContain("#### ~ 読むだけ");
  expect(base).not.toContain("gh pr create --fill -a cognitom");
  expect(base.split("\n").filter((line) => line === "## GitHub")).toHaveLength(1);
});

test("build: 元のルールを作り直すときは、その下のオーバーライドの例と、今のバージョンのオーバーライドのルールも渡す", async () => {
  const examples = BUNDLED_EXAMPLES.replace("gh pr create --fill --base main\n```", "gh pr create --fill --base main\n```\n```\ngh pr create --fill --draft\n```\n> https://github.com/cognitom/den/pull/270");
  const { print, prompts } = fakePrint(["version = 0"]);
  await buildRules({ examples, current: BUNDLED_RULES, user: false, rounds: 1, print, help: noHelp });
  expect(prompts[0]).toContain("- rule pr-create（例が変わった）");
  expect(prompts[0]).toContain("gh pr create --fill -a cognitom");
  expect(prompts[0]).toContain('id = "create-assign"');
});

test("den filter --check: 付いてくる例の一覧は付いてくるルールだけで確かめる。利用者の例の一覧は利用者のルールも合わせて確かめる", () => {
  const set = withUser(`${USER_TOML}\n[[rule]]\nid = "toolbox-git"\nkind = "command"\nfire = "done"\nunwrap = "elevated"\ntext = ["git を x"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "git"\nsub = ["push"]\n`);
  expect(set.problems).toEqual([]);
  const md = `${USER_MD}\n### git を x [shell] :toolbox-git\n\`\`\`\ngit push -n\n\`\`\`\n`;
  expect(checkAll(set, md).map((report) => [report.list, report.failures.map((failure) => [failure.id, failure.actual])])).toEqual([
    ["標準フィルター", []],
    ["カスタムフィルター", []],
  ]);
  // 利用者の例の一覧では、付いてくるルールの記録も比べる
  const pushed = md.replace("git push -n", "git push origin polar/1").replace("### git を x", "### polar/1 に push / git を x");
  expect(checkAll(set, pushed)[1]!.failures).toEqual([]);
  expect(checkAll(set, pushed.replace("### polar/1 に push / git を x", "### git を x"))[1]!.failures).toMatchObject([{ id: "toolbox-git", actual: ["polar/1 に push", "git を x"], extra: ["push"] }]);
});

test("build: 見出しにない文を出したルールも外れに数え、作り直す。その例も渡し、合格のハッシュを書かない", async () => {
  const broad = (toml: string) => toml.replace('sub = [["invite"]]', 'sub = [["invite", "run"]]');
  const broken = broad(STAMPED);
  const set = withUser(broken);
  expect(checkExamples(parseExamples(USER_MD), set, set.userContext!).failures).toMatchObject([{ id: "toolbox-run", actual: ["toolbox でエージェントを起こした（cognitom/den#263）", "toolbox の設定を変更（run）"], extra: ["toolbox-config"] }]);
  // 例は変わっていなくても、出しすぎるルールを作り直し、外れた例のルールと例も渡す
  const { print, prompts } = fakePrint([`version = 0\n\n${RULE_CONFIG}`, '{"item": "rule toolbox-config", "choice": "new", "reason": "run に合わない"}']);
  const fixed = await buildRules({ examples: USER_MD, current: broken, user: true, rounds: 1, print, help: noHelp });
  expect(prompts[0]).toContain("- rule toolbox-config（ほかのフィルターのルールの例で、見出しにないテキストを記録する）");
  expect(prompts[0]).toContain("toolbox run cognitom/den#263");
  expect(prompts[0]).toContain('id = "toolbox-run"');
  expect(unstamped(fixed.toml!)).toBe(unstamped(STAMPED));
  // 作り直しても出しすぎるなら、ハッシュのないルールに合格のハッシュを書かない
  const bare = broken.replace(/(id = "toolbox-config"\n)source = ".*"\n/, "$1");
  expect(splitItems(bare).items.get("rule toolbox-config")!.source).toBeNull();
  const again = await buildRules({ examples: USER_MD, current: bare, user: true, rounds: 1, print: fakePrint([`version = 0\n\n${broad(RULE_CONFIG)}`]).print, help: noHelp });
  expect(splitItems(again.toml!).items.get("rule toolbox-config")!.source).toBe("");
});

test("例の確かめは、すべてのルールの記録を見出しの文と比べる。オーバーライドの例は extends を見る", () => {
  const md = (heading: string) => `## x\n\n${heading}\n\`\`\`\nsudo apt-get install -y jq\n\`\`\`\n`;
  // ほかのルールの記録も出れば外れる
  expect(checkExamples(parseExamples(md("### パッケージを入れた（apt-get） [shell, danger] :install")), bundled).failures).toMatchObject([
    { id: "install", expected: ["パッケージを入れた（apt-get）"], actual: ["sudo を実行", "パッケージを入れた（apt-get）"], reason: "テキストが違います" },
  ]);
  // 文が同じでも、その :id の記録がなければ外れる
  expect(checkExamples(parseExamples(md("### sudo を実行 / パッケージを入れた（apt-get） [shell, danger] :push")), bundled).failures).toMatchObject([{ reason: ":push のフィルターのルールの記録が出ません（:elevate、:install）" }]);
  // 二重に出れば外れる（元の記録を書き換えず、別の記録として出すルール）
  const doubled = withUser('[[rule]]\nid = "edit-x"\nkind = "github"\nfire = "ok"\nunwrap = "basic"\ntext = ["{what} を x"]\ntags = ["github"]\n[[rule.when]]\ncommand = "gh"\nsub = ["issue", "edit"]\nhas = ["--milestone"]\n[rule.take]\nwhat = { sub = 1 }');
  const assign = "## x\n\n### issue #263 を編集 [github] :edit\n```\ngh issue edit 263 --add-label bug\n```\n> https://github.com/cognitom/den/issues/263\n\n#### issue を x [github] :edit-x\n```\ngh issue edit 263 --milestone a\n```\n> https://github.com/cognitom/den/issues/263\n";
  expect(live(doubled, "gh issue edit 263 --milestone a", "https://github.com/cognitom/den/issues/263")).toEqual(["issue #263 を編集", "issue を x"]);
  expect(checkExamples(parseExamples(assign.replace("#### issue を x", "### issue を x")), doubled).failures).toMatchObject([{ id: "edit-x", actual: ["issue #263 を編集", "issue を x"], reason: "テキストが違います" }]);
  expect(checkExamples(parseExamples(assign), doubled).failures).toMatchObject([{ id: "edit-x", reason: ":edit-x は :edit のオーバーライド（extends）ではありません" }]);
  const extended = withUser('[[rule]]\nid = "edit-x"\nkind = "github"\nfire = "ok"\nunwrap = "basic"\nextends = "edit"\nsuffix = "（x）"\ntags = ["important"]\n[[rule.when]]\ncommand = "gh"\nsub = ["issue", "edit"]\nhas = ["--milestone"]');
  const milestone = assign.replace("#### issue を x [github]", "#### issue #263 を編集（x） [github, important]");
  expect(checkExamples(parseExamples(milestone), extended).failures).toEqual([]);
});

test("利用者のルールを読み、付いてくるルールと合わせて検出する", () => {
  const set = withUser();
  expect(set.problems).toEqual([]);
  expect(live(set, "toolbox run cognitom/den#263 && sudo ls")).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）", "sudo を実行"]);
  expect(live(set, "toolbox status")).toEqual([]);
  expect(live(set, "sudo docker exec web sh")).toEqual(["sudo を実行", "docker exec を実行"]);
  // 付いてくる例の一覧も利用者の例の一覧も、すべて合う
  expect(checkAll(set, USER_MD).map((report) => [report.list, report.failures])).toEqual([["標準フィルター", []], ["カスタムフィルター", []]]);
  // 記録の :id
  expect(ruleEvents("toolbox invite cognitom/den", "", set, set.context)).toEqual([{ text: "toolbox の設定を変更（invite）", tags: ["shell"], url: null, rule: "toolbox-config", kind: "command" }]);
});

test("利用者のファイルが読めなければ、利用者の分だけ飛ばして付いてくるルールで動き続ける", () => {
  const set = withUser("[[rule]\nid = ");
  expect(set.userLoaded).toBe(false);
  expect(set.problems).toMatchObject([{ origin: "user", message: expect.stringContaining("TOML として読めません") }]);
  expect(live(set, "toolbox run x && sudo docker exec web sh")).toEqual(["sudo を実行", "docker exec を実行"]);
});

test("カスタムフィルターの web と alert のタグは知らないタグにならず、記録にそのタグで出る", () => {
  const source = `${USER_TOML}\n\n[[rule]]\nid = "curl-out"\nkind = "command"\nunwrap = "elevated"\ntext = ["外のホストにつないだ（curl）"]\ntags = ["shell", "web", "alert"]\n[[rule.when]]\ncommand = "curl"\n`;
  const set = withUser(source);
  expect(set.problems).toEqual([]);
  expect(ruleEvents("curl https://api.example.com/x", "", set, set.context)).toEqual([
    { text: "api.example.com/x を開いた", tags: ["web"], url: null, rule: "web-open", kind: "command" },
    { text: "外のホストにつないだ（curl）", tags: ["shell", "web", "alert"], url: null, rule: "curl-out", kind: "command" },
  ]);
});

test("標準フィルターの :clone は外の元の clone を検出し（GitHub なら owner/repo）、:web-open は curl・wget の外のホストの最初の URL を WebFetch と同じ形で取得する", () => {
  expect(live(bundled, 'git clone "$REPO"')).toEqual(["リポジトリを clone した"]);
  expect(live(bundled, "wget -q -O out.html --header 'Accept: text/html' -U bot https://example.com/a")).toEqual(["example.com/a を開いた"]);
  expect(live(bundled, 'wget "https://$h/a"')).toEqual(["wget でページを開いた"]);
  for (const command of ["wget -P /tmp http://web/a", "wget -V", 'curl "ftp://$h/x"', "curl --unix-socket /var/run/docker.sock http://d/v1/info"]) expect(live(bundled, command)).toEqual([]);
  expect(live(bundled, "git -C ~/src clone --recursive -j 4 git@github.com:Someone/Lib")).toEqual(["Someone/Lib を clone した"]);
  expect(live(bundled, "sudo git clone https://github.com/someone/lib.git /opt/lib")).toEqual(["sudo を実行", "someone/lib を clone した"]);
  expect(live(bundled, "gh repo clone github.com/someone/lib")).toEqual(["someone/lib を clone した"]);
  expect(live(bundled, 'gh repo clone "$REPO"')).toEqual(["リポジトリを clone した"]);
  expect(live(bundled, "git clone --depth=1 https://gitlab.com/someone/lib")).toEqual(["リポジトリを clone した"]);
  for (const command of ["git clone ../lib", "git clone /srv/git/lib.git", "git clone ~/lib", "git clone FILE:///srv/lib", "git clone", "gh repo clone --help"]) expect(live(bundled, command)).toEqual([]);
  // clone に失敗したら出さない
  expect(finishRules(prepareRules("git clone https://github.com/someone/lib", bundled), "fatal: repository not found", { failed: true, rejected: false }, bundled)).toEqual([]);

  expect(live(bundled, "curl example.com/docs?q=1")).toEqual(["example.com/docs を開いた"]);
  expect(live(bundled, "curl --url https://user:pw@api.example.com:8443/v1/%E3%81%82 -o /dev/null")).toEqual(["api.example.com:8443/v1/あ を開いた"]);
  expect(live(bundled, "curl -s http://localhost:3000/a https://api.example.com/b")).toEqual(["api.example.com/b を開いた"]);
  expect(live(bundled, 'curl "https://${HOST}/x"')).toEqual(["curl でページを開いた"]);
  expect(live(bundled, "curl $URL")).toEqual(["curl でページを開いた"]);
  expect(live(bundled, "curl --trace-ascii t.log --socks5-hostname 127.0.0.1:9050 -k api.example.com/x")).toEqual(["api.example.com/x を開いた"]);
  for (const command of [
    "curl -V",
    "curl -h all",
    "curl http://[::1]:8080/",
    "curl http://0.0.0.0/",
    "curl http://LOCALHOST./",
    "curl http://0/",
    "curl http://127.0.0.1:${PORT:-80}/",
    "curl file:///etc/hosts",
    "curl --password hunter2",
    "curl dir$x/file",
  ]) expect(live(bundled, command)).toEqual([]);
});

test("知らないタグ、:id の重複、知らないコードの判定、文字列でない map の値、ルールの知らない鍵を問題にする", () => {
  const source = [
    '[[rule]]\nid = "elevate"\ntext = ["x"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "x"',
    '[[rule]]\nid = "toolbox-run"\ntext = ["x"]\ntags = ["sparkle"]\n[[rule.when]]\ncommand = "toolbox"',
    '[[rule]]\nid = "odd"\ntext = ["x"]\n[[rule.when]]\ncommand = "x"\ncheck = "no-such-check"',
    '[[rule]]\nid = "mapped"\ntext = ["{x|path}"]\n[[rule.when]]\ncommand = "x"\n[rule.take]\nx = [{ sub = 1, map = { a = 1 } }]',
    '[[rule]]\nid = "old"\nstatus = "planned"\ntext = ["x"]\n[[rule.when]]\ncommand = "x"',
  ].join("\n");
  expect(withUser(source).problems.map((problem) => problem.message)).toEqual([
    ":elevate が重なっています",
    ":toolbox-run: 知らないタグ sparkle",
    ":odd: 知らないコードの判定 no-such-check",
    ":mapped: x の map の値が文字列ではありません（a）",
    ":old: 知らないキー status",
  ]);
});

test("知らない鍵（表の後ろに書いて表の中の鍵になったものなど）を問題にし、読めないファイルも問題にする", async () => {
  const late = withUser('version = 0\ndisable = ["docker-exec"]\n[context]\nown = "cognitom/den"\ncolor = 1\n');
  expect(late.problems.map((problem) => problem.message)).toEqual(["知らないキー disable", "知らないキー context.color"]);
  // 形の違う鍵（[[rule]] を [rule] と書いたものなど）
  expect(withUser('[rule]\nid = "x"\n[grammar]\ngh = 1\n').problems.map((problem) => problem.message)).toEqual(["rule のスキーマが違います（[[rule]] で書く）", "grammar のスキーマが違います（[grammar.<名前>] で書く）"]);
  const denied = loadRules(BUNDLED_RULES, { path: "/x/commands.toml", error: "EACCES" });
  expect(denied.problems).toEqual([{ origin: "user", message: "/x/commands.toml を読めません（EACCES）" }]);
  expect(denied.userLoaded).toBe(false);
  // 読めないファイル（ここではディレクトリ）でも、den filter と den doctor は落ちずに問題として出す
  await mkdir(join(dir, "filter.toml"));
  const err: string[] = [];
  expect(await runRules([], { configDir: dir, repoDir: dir, out: () => undefined, err: (text) => err.push(text) })).toBe(1);
  expect(err[0]).toMatch(/^カスタムフィルター: .*filter\.toml を読めません（E[A-Z]+）$/);
});

test("編集の分も、結果の URL の並びを進める（編集の URL を作成と取り違えない）", () => {
  const output = "https://github.com/cognitom/den/pull/5\nhttps://github.com/cognitom/den/pull/6";
  expect(live(bundled, "gh pr edit 5 --add-label x && gh pr create --fill", output)).toEqual(["PR #5 を編集", "PR #6 を作成"]);
  expect(live(bundled, "gh pr create --fill && gh pr edit 5 --add-label x", output)).toEqual(["PR #5 を作成", "PR #5 を編集"]);
  // ここからは作成の番号だけを見る
  const created = (set: ReturnType<typeof loadRules>, command: string, output = "") => live(set, command, output).filter((text) => !text.endsWith("を編集"));
  // 番号の分かる編集は、その番号の URL だけを取る。合う URL がなければ並びを進めない
  expect(created(bundled, "gh issue edit 5 -F a.md && gh issue create -F b.md", "https://github.com/cognitom/den/issues/6")).toEqual(["issue #6 を作成"]);
  expect(created(bundled, "gh pr edit 5 --add-label x && gh pr create --fill", "https://github.com/cognitom/den/pull/6\nhttps://github.com/cognitom/den/pull/5")).toEqual(["PR #6 を作成"]);
  // 標準出力をファイルに振り向けた段は、並びを進めない（2>/dev/null は進める）
  expect(created(bundled, "gh issue edit -F a.md >/dev/null && gh issue create -F b.md", "https://github.com/cognitom/den/issues/6")).toEqual(["issue #6 を作成"]);
  // 出力を捨てた作成は、番号なしで出す
  expect(created(bundled, "gh issue create -F a.md > out.txt && gh issue create -F b.md", "https://github.com/cognitom/den/issues/6")).toEqual(["issue を作成", "issue #6 を作成"]);
  expect(created(bundled, "gh issue create -F a.md &>/dev/null", "https://github.com/cognitom/den/issues/6")).toEqual(["issue を作成"]);
  expect(created(bundled, "gh pr create --fill >/dev/null && N=$(gh pr view --json number -q .number) && gh pr edit $N --add-label x | tail -1", "https://github.com/cognitom/den/pull/7")).toEqual(["PR を作成"]);
  expect(created(bundled, "gh issue create -F a.md 2>/dev/null", "https://github.com/cognitom/den/issues/6")).toEqual(["issue #6 を作成"]);
  // 名前の当たらないコマンドは読まない
  expect(prepareRules("echo 'x", bundled)).toEqual([]);
  expect(prepareRules("echo 'sudo", bundled)).toEqual([{ fixed: "unclear" }]);
});

test("番号の分かるマージは、その番号の Merged の行だけからリポジトリを取る", () => {
  const output = "✓ Merged pull request o/x#3\n✓ Merged pull request cognitom/den#85";
  expect(live(bundled, "gh pr merge 3 -R o/x && gh pr merge 85", "✓ Merged pull request o/x#3")).toEqual(["PR o/x#3 をマージ", "PR #85 をマージ"]);
  expect(live(bundled, "gh pr merge 85 && gh pr merge -R o/x", output)).toEqual(["PR #85 をマージ", "PR o/x#3 をマージ"]);
  // 番号とリポジトリがコマンドで決まっても、番号の合う行は読んだものとして進める
  const squashed = "✓ Squashed and merged pull request o/r#5 (a)\n✓ Squashed and merged pull request cognitom/den#6 (b)";
  expect(live(bundled, "gh pr merge 5 -R o/r --squash && gh pr merge --squash", squashed)).toEqual(["PR o/r#5 をマージ", "PR #6 をマージ"]);
});

test("試すだけの push（--dry-run・-n）は検出しない", () => {
  expect(live(bundled, "git push --dry-run origin main")).toEqual([]);
  expect(live(bundled, "git push -n -f origin main")).toEqual([]);
});

test("標準出力を端末や標準エラーに振り向けた段は、出力を隠したとみなさない。記号で終わるコマンドの名前も絞り込みに当たる", () => {
  const url = "https://github.com/cognitom/den/issues/6";
  expect(live(bundled, "gh issue create -F a.md >/dev/stderr", url)).toEqual(["issue #6 を作成"]);
  expect(live(bundled, "gh issue create -F a.md 1>/dev/fd/2", url)).toEqual(["issue #6 を作成"]);
  expect(live(bundled, "gh issue create -F a.md >/dev/tty", url)).toEqual(["issue #6 を作成"]);
  const plus = loadRules(BUNDLED_RULES, { source: '[[rule]]\nid = "gpp"\ntext = ["g++ を実行"]\n[[rule.when]]\ncommand = "g++"', path: "x" });
  expect(live(plus, "g++ -o a a.c")).toEqual(["g++ を実行"]);
  expect(live(plus, "g++x a.c")).toEqual([]);
});

test("パイプや置き換えに渡した段の作成は、結果に URL があればその番号、なければ番号なしで出す。タイトルは --title・-t から取る", () => {
  const pick = (command: string, output = "") => ruleEvents(command, output, bundled).filter((event) => event.kind === "github").map((event) => [event.text, event.title ?? null]);
  const url = "https://github.com/cognitom/den/issues/6";
  expect(pick("gh issue create -t 'x を直す' -b y | tail -1", "373")).toEqual([["issue を作成", "x を直す"]]);
  expect(pick("A=$(gh issue create --title x -b y) && echo A=$A", "A=372")).toEqual([["issue を作成", "x"]]);
  expect(pick("echo `gh issue create --title=x -b y`", "")).toEqual([["issue を作成", "x"]]);
  expect(pick("cat <(gh issue create -t x -b y)", "")).toEqual([["issue を作成", "x"]]);
  // 結果に URL が出ていれば、番号を取る（置き換えの中の段の URL は、外で echo されることが多い）
  expect(pick("gh issue create -t x -b y 2>&1 | tail -3", url)).toEqual([["issue #6 を作成", "x"]]);
  expect(pick("a=$(gh issue create -t x -b y) && echo $a", url)).toEqual([["issue #6 を作成", "x"]]);
  expect(pick("gh pr create --fill | cat", "")).toEqual([["PR を作成", null]]);
  // アサインのオーバーライドもタイトルを持つ
  expect(pick("gh issue create -t x -b y --assignee cognitom-bot | tail -1", "")).toEqual([["issue を作成（cognitom-bot にアサイン）", "x"]]);
  // パイプにも置き換えにも渡さず、結果に URL がなければ出さない。使い方を見るだけの段は出さない
  expect(pick("gh issue create -t x -b y", "")).toEqual([]);
  expect(pick("gh issue create -t x -b y; echo $(date)", "")).toEqual([]);
  expect(pick("gh pr create --help | grep -i attach", "--attach strings")).toEqual([]);
  expect(pick("X=$(gh issue create -h)", "")).toEqual([]);
  // ブラウザで開くだけ、試すだけの段も出さない
  expect(pick("gh issue create --web -t x | cat", "")).toEqual([]);
  expect(pick("gh issue create -w | cat", "")).toEqual([]);
  expect(pick("gh pr create --dry-run --fill | tail -5", "Would have created a Pull Request with:")).toEqual([]);
  expect(pick("gh pr create -w | cat", "")).toEqual([]);
  // 置き換え・展開を含むタイトルは取らない（展開した後の字が分からない）。引用符だけのタイトルは取る
  expect(pick(`gh issue create --title "fix: $(git log -1 --format=%s)" -b y | tail -1`, "")).toEqual([["issue を作成", null]]);
  expect(pick(`gh issue create -t "fix: $T" -b y | tail -1`, "")).toEqual([["issue を作成", null]]);
  expect(pick("gh issue create --title=${T} -b y | tail -1", "")).toEqual([["issue を作成", null]]);
  expect(pick(`gh issue create -t 'fix: $T' -b "$BODY" | tail -1`, "")).toEqual([["issue を作成", "fix: $T"]]);
});

test("読み直した中の文字列が読み切れないときも「読み切れないコマンドを実行」を出す", () => {
  expect(live(bundled, `bash -c 'sudo ls "x'`)).toEqual(["sudo を実行", "読み切れないコマンドを実行"]);
  expect(live(bundled, `eval 'docker exec web "x'`)).toEqual(["docker exec を実行", "読み切れないコマンドを実行"]);
  expect(live(bundled, `su -c 'ls "x'`)).toEqual(["su を実行"]);
});

test("前置きの権限を切り替えるコマンドの、まとめて書いた短いオプションを読む", () => {
  expect(live(bundled, "sudo -Eu root docker exec web ls")).toEqual(["sudo を実行", "docker exec を実行"]);
  expect(live(bundled, "sudo -iu polar docker exec web ls")).toEqual(["sudo を実行", "docker exec を実行"]);
});

test("den filter はルールの一覧を表で出し（種類（標準・カスタム）、:id、記録の文、タグ）、標準フィルターとカスタムフィルターの件数を添える", async () => {
  const set = withUser();
  const table = rulesTable(set);
  expect(table.split("\n")[0]).toBe("| 種類 | :id | 記録のテキスト | タグ |");
  expect(table).toContain("| 標準 | :docker-exec | docker exec を実行 | danger |");
  expect(table).toContain("| 標準 | :repo-create | リポジトリ {name} を作成 | github, important |");
  expect(table).toContain("| 標準 | :push-force | {repo_label} の {branch} に強制 push / {branch} に強制 push / {repo_label} に強制 push / 強制 push | shell, danger |");
  expect(table).toContain("| カスタム | :toolbox-run | toolbox でエージェントを起こした（{target}） | claude, important |");
  await Bun.write(join(dir, "filter.toml"), USER_TOML);
  const out: string[] = [];
  expect(await runRules([], { configDir: dir, repoDir: dir, out: (text) => out.push(text), err: () => undefined })).toBe(0);
  expect(out[0]).toContain(":toolbox-config");
  const user = set.rules.filter((rule) => rule.origin === "user").length;
  expect(user).toBeGreaterThan(0);
  expect(out[1]).toBe(`標準フィルター ${set.rules.length - user} 件、カスタムフィルター ${user} 件`);
  expect(await runRules(["--nope"], { configDir: dir, repoDir: dir, out: () => undefined, err: () => undefined })).toBe(2);
});

test("1 つのコマンドに合うルールは全部出し、extends は元の記録を書き換える", () => {
  expect(ruleEvents("sudo apt-get install -y jq", "", bundled).map((event) => [event.rule, event.text])).toEqual([
    ["elevate", "sudo を実行"],
    ["install", "パッケージを入れた（apt-get）"],
  ]);
  expect(ruleEvents("claude -p --dangerously-skip-permissions x", "", bundled).map((event) => [event.rule, event.text, event.tags])).toEqual([
    ["claude-wide-permissions", "Claude をヘッドレスで実行（許可を広げて）", ["claude", "danger"]],
  ]);
});

test("当たりは readCommands の並びでの番号と全部の名前を持ち、partSpan は伏せた後のコマンドでその範囲を引く。並びがそろわない・番号にないときは null", () => {
  const command = "cd /x; sudo bash -c 'docker ps' 2>&1 | tee out; docker pull y";
  const names = ["cd", "sudo", "tee", "docker"];
  const parts = finishRules(prepareRules(command, bundled), "", { failed: false, rejected: false }, bundled).map((match) => [match.rule, match.part]);
  // bash -c の中の docker ps も、外の sudo の単純なコマンドの番号
  expect(parts).toEqual([
    ["elevate", { index: 1, names }],
    ["docker", { index: 1, names }],
    ["docker", { index: 3, names }],
  ]);
  expect(partSpan(command, { index: 1, names })).toEqual([7, 31]);
  expect(command.slice(7, 31)).toBe("sudo bash -c 'docker ps'");
  expect(partSpan("FOO=*** docker pull y", { index: 0, names: ["docker"] })).toEqual([0, 21]);
  expect(partSpan(command, { index: 1, names: ["cd", "docker", "tee", "docker"] })).toBeNull();
  expect(partSpan(command, { index: 9, names })).toBeNull();
});

test("伏せて中のコマンドが消え、並びがずれたら、partSpan は同じ名前の別の部分に範囲を付けない", () => {
  // $( … ) の中も 1 つに数える。伏せると GH_TOKEN の値ごと gh auth token が消え、gh issue create が 1 つ前の番号になる
  const command = 'GH_TOKEN="$(gh auth token)" gh pr create --fill; gh issue create --title t';
  const redacted = "GH_TOKEN=*** gh pr create --fill; gh issue create --title t";
  const parts = prepareRules(command, bundled).flatMap((hit) => ("part" in hit && hit.part ? [hit.part] : []));
  expect(parts.map((part) => part.index)).toEqual([1, 2]);
  expect(parts[0]!.names).toEqual(["gh", "gh", "gh"]);
  for (const part of parts) expect(partSpan(redacted, part)).toBeNull();
  // 伏せても並びが変わらなければ、範囲を引く
  expect(partSpan("GH_TOKEN=*** gh pr create --fill; gh issue create --title t", { index: 1, names: ["gh", "gh"] })).toEqual([34, 59]);
});

test("文法は 3 段まで読み、別名は両向きを同じに見て、まとめて書いた短いオプションを読む", () => {
  // gh pr merge の -R（3 段目の文法）。gh の -R（1 段目）も
  expect(live(bundled, "gh pr merge 8 -R cognitom/polar --squash")).toEqual(["PR polar#8 をマージ"]);
  expect(live(bundled, "gh -R cognitom/polar pr merge 8")).toEqual(["PR polar#8 をマージ"]);
  expect(live(bundled, "gh pr merge 8 --repo=cognitom/polar")).toEqual(["PR polar#8 をマージ"]);
  // 別名は両向き（git push の -d と --delete、--force と -f）
  expect(live(bundled, "git push -d origin x")).toEqual(["x を消した（push）"]);
  expect(live(bundled, "git push origin x --force")).toEqual(["x に強制 push"]);
  // まとめて書いた短いオプション（bundles のあるコマンドだけ）
  expect(live(bundled, "git push -qf origin x")).toEqual(["x に強制 push"]);
});

test("ツールを呼んだときの当たりはコマンドの全文を持たず、結果が届いてから値を決める", () => {
  // 持つのは取り出す値（タイトル）だけで、本文は持たない
  const prepared = prepareRules("gh issue create --title 'git push を直す' --body 'ひみつの本文'", bundled);
  expect(JSON.stringify(prepared)).not.toContain("ひみつ");
  const [match] = finishRules(prepared, "https://github.com/cognitom/den/issues/9", { failed: false, rejected: false }, bundled);
  expect(renderMatch(match!, bundled.context)).toMatchObject({ text: "issue #9 を作成", rule: "issue-create", title: "git push を直す" });
  // 失敗したら、github のルール（fire = ok）は出さず、command のルール（fire = done）は出す。止められたら command のルールも出さない
  const both = prepareRules("sudo ls && gh pr merge 3", bundled);
  expect(finishRules(both, "", { failed: true, rejected: false }, bundled).map((item) => item.rule)).toEqual(["elevate"]);
  expect(finishRules(both, "", { failed: true, rejected: true }, bundled)).toEqual([]);
});

test("トランスクリプトの読み取りは、利用者のルールを読んで記録に :id を付ける", async () => {
  const previous = process.env.DEN_CONFIG_DIR;
  process.env.DEN_CONFIG_DIR = dir;
  try {
    await Bun.write(join(dir, "filter.toml"), USER_TOML);
    expect(currentRules().rules.some((rule) => rule.id === "toolbox-run")).toBe(true);
    const reader = new TalkReader();
    reader.read(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "toolbox run cognitom/den#263; docker exec web sh" } }] } }));
    reader.read(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "" }] } }));
    const [item] = reader.take().items;
    expect(item?.kind === "rules" && item.matches.map((match) => [match.rule, renderMatch(match, { own: "cognitom/den", repos: [] })?.text])).toEqual([
      ["toolbox-run", "toolbox でエージェントを起こした（cognitom/den#263）"],
      ["docker-exec", "docker exec を実行"],
    ]);
    // 壊れたファイルに書き換えたら、利用者の分だけ飛ばす
    await Bun.write(join(dir, "filter.toml"), "[[rule]\n");
    expect(currentRules().userLoaded).toBe(false);
    expect(prepareRules("toolbox run x; docker exec web sh").map((hit) => ("rule" in hit ? [hit.rule, hit.ext.map((ext) => ext.rule)] : hit.fixed))).toEqual([["docker", ["docker-exec"]]]);
  } finally {
    if (previous === undefined) delete process.env.DEN_CONFIG_DIR;
    else process.env.DEN_CONFIG_DIR = previous;
  }
});

test("den doctor: 利用者のファイルが読めない、例が合わない、ルールのファイルがないときは要対応", async () => {
  const options = (): DoctorOptions => ({
    home: dir,
    repoDir: join(dir, "den"),
    reposFile: join(dir, "repos.json"),
    which: () => null,
    self: join(dir, "den/dist/den"),
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    socket: async () => {
      throw new Error("connect ENOENT");
    },
    http: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    configDir: dir,
  });
  const rules = async () => (await doctor(options())).find((check) => check.kind === "rules")!;
  expect(await rules()).toMatchObject({ ok: true, detail: expect.stringContaining("カスタムフィルター 0 件") });
  await Bun.write(join(dir, "filter.md"), USER_MD);
  expect(await rules()).toMatchObject({ ok: false, label: "コマンドフィルター", fix: "den filter build --user", detail: expect.stringContaining("filter.md から作った filter.toml がありません") });
  await Bun.write(join(dir, "filter.toml"), USER_TOML);
  expect(await rules()).toMatchObject({ ok: true, detail: expect.stringContaining("カスタムフィルター 2 件。") });
  await Bun.write(join(dir, "filter.toml"), USER_TOML.replace("toolbox でエージェントを起こした（{target}）", "toolbox を起こした"));
  expect(await rules()).toMatchObject({ ok: false, detail: expect.stringContaining("カスタムフィルターの例の検証エラー 1 件（:toolbox-run の 10 行目）") });
  await Bun.write(join(dir, "filter.toml"), "[[rule]\n");
  expect(await rules()).toMatchObject({ ok: false, detail: expect.stringContaining("カスタムフィルター: TOML として読めません") });
  // 読めないファイル（ここではディレクトリ）でも落ちずに要対応
  await rm(join(dir, "filter.toml"));
  await mkdir(join(dir, "filter.toml"));
  expect(await rules()).toMatchObject({ ok: false, detail: expect.stringMatching(/filter\.toml を読めません（E[A-Z]+）/) });
});

test("前の名前（commands.md・commands.toml）のファイルは、読まず、移さない", async () => {
  await Bun.write(join(dir, "commands.md"), USER_MD);
  await Bun.write(join(dir, "commands.toml"), USER_TOML);
  const previous = process.env.DEN_CONFIG_DIR;
  process.env.DEN_CONFIG_DIR = dir;
  try {
    expect(live(currentRules(), "toolbox run cognitom/den#263")).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.DEN_CONFIG_DIR;
    else process.env.DEN_CONFIG_DIR = previous;
  }
  const out: string[] = [];
  expect(await runRules(["--check"], { configDir: dir, out: (text) => out.push(text), err: () => undefined })).toBe(0);
  expect(out.join("\n")).not.toContain("カスタムフィルターの例");
  expect(filterPath(dir, "rules")).toBe(join(dir, "filter.toml"));
  expect(await Bun.file(join(dir, "filter.toml")).exists()).toBe(false);
  expect(await Bun.file(join(dir, "filter.md")).exists()).toBe(false);
  expect(await Bun.file(join(dir, "commands.toml")).exists()).toBe(true);
});

test("command.switch の :id の標準フィルターは検出せず、ほかの標準フィルターとカスタムフィルターは今までどおり検出する。filter.toml は作り直さない", async () => {
  await Bun.write(join(dir, "filter.toml"), USER_TOML);
  const previous = process.env.DEN_CONFIG_DIR;
  process.env.DEN_CONFIG_DIR = dir;
  try {
    const command = "toolbox run cognitom/den#263 && sudo ls && docker exec web sh";
    expect(live(currentRules(), command)).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）", "sudo を実行", "docker exec を実行"]);
    // 頭の : はあってもなくてもよく、# から後ろは読まない
    await Bun.write(join(dir, "command.switch"), "# うるさいので切る\noff :elevate\non docker\n\n");
    const set = currentRules();
    expect(set.problems).toEqual([]);
    expect(set.byId.has("elevate")).toBe(false);
    expect(live(set, command)).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）", "docker exec を実行"]);
    // ツールを呼んだときの当たりにも出ない
    expect(prepareRules("sudo ls").filter((hit) => "rule" in hit && hit.rule === "elevate")).toEqual([]);
    // 元のルールを OFF にすると、それを書き換える標準フィルターも出ないが、問題にはしない
    await Bun.write(join(dir, "command.switch"), "off docker\n");
    expect(currentRules().problems).toEqual([]);
    expect(live(currentRules(), command)).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）", "sudo を実行"]);
    // 書き換える標準フィルターだけを OFF にすれば、元の記録が出る
    await Bun.write(join(dir, "command.switch"), "off push-force\n");
    expect(live(currentRules(), "git push -f origin main", "")).toEqual(live(loadRules(BUNDLED_RULES, null, { ids: ["push-force"], path: "x" }), "git push -f origin main", ""));
    expect(live(currentRules(), "git push -f origin main", "")).not.toEqual(live(bundled, "git push -f origin main", ""));
    // 消せば、また検出する
    await rm(join(dir, "command.switch"));
    expect(live(currentRules(), command)).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）", "sudo を実行", "docker exec を実行"]);
  } finally {
    if (previous === undefined) delete process.env.DEN_CONFIG_DIR;
    else process.env.DEN_CONFIG_DIR = previous;
  }
  expect(await Bun.file(join(dir, "filter.toml")).text()).toBe(USER_TOML);
  // den filter の件数に OFF の数を添える
  await Bun.write(join(dir, "command.switch"), "off :elevate\n");
  const out: string[] = [];
  expect(await runRules([], { configDir: dir, out: (text) => out.push(text), err: () => undefined })).toBe(0);
  expect(out.slice(-2)).toEqual([expect.stringMatching(/^標準フィルター \d+ 件（ほかに OFF 1 件）、カスタムフィルター 2 件$/), "OFF: :elevate"]);
});

test("command.switch は off の :id を、頭の : を外して読む。頭の : の有無によらず同じ名前は後の行を使い、前の形の @ は外さない", () => {
  expect(parseOffList("off elevate\noff :docker  # 切る\noff push\noff :docker\non push\nwatch\noff pr-draft\non :pr-draft\n")).toEqual(["elevate", "docker"]);
  expect(parseOffList("off @elevate\n")).toEqual(["@elevate"]);
});

test("OFF にした標準フィルターを書き換える標準フィルターは、その元から外し、同じ :id のカスタムフィルターにくっつかない", () => {
  const custom = `[[rule]]\nid = "docker"\ntext = ["自前の docker"]\ntags = ["docker"]\n[[rule.when]]\ncommand = "docker"\n`;
  const set = loadRules(BUNDLED_RULES, { source: custom, path: "/x/filter.toml" }, { ids: ["docker"], path: "/x/command.switch" });
  expect(set.problems).toEqual([]);
  expect(set.byId.has("docker-exec")).toBe(false);
  expect(live(set, "docker exec web sh")).toEqual(["自前の docker"]);
  // 元の一部だけを OFF にすれば、残りの元には付いたまま
  const partial = loadRules(BUNDLED_RULES, null, { ids: ["issue-create"], path: "/x/command.switch" });
  expect(partial.byId.get("create-assign")?.extends).toEqual(["pr-create"]);
});

test("build --user: command.switch を読み、OFF にした標準フィルターを除いて例を確かめる。標準フィルターにない :id があれば知らせて 1 で終わる", async () => {
  await Bun.write(join(dir, "filter.md"), USER_MD.replace("toolbox run cognitom/den#263\n", "toolbox run cognitom/den#263 && sudo ls\n"));
  const build = async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRules(["build", "--user", "--all", "--rounds", "1"], { configDir: dir, out: (text) => out.push(text), err: (text) => err.push(text), print: fakePrint([NEXT]).print, help: noHelp });
    return { code, out, err };
  };
  // OFF にしなければ、sudo の記録も出て合わない
  expect((await build()).code).toBe(1);
  await Bun.write(join(dir, "command.switch"), "off :elevate\n");
  const ok = await build();
  expect(ok.code).toBe(0);
  expect(ok.out.at(-1)).toBe("カスタムフィルターの例 3 件のうち、検証エラー 0 件");
  await Bun.write(join(dir, "command.switch"), "off :elevate\noff :gone-away\n");
  const unknown = await build();
  expect(unknown.code).toBe(1);
  expect(unknown.err).toContain(`標準フィルター: ${join(dir, "command.switch")} の :gone-away は標準フィルターにありません`);
});

test("den doctor: command.switch を読めないとき、カスタムフィルターが OFF にした標準フィルターを書き換えるときは、それぞれの直し方を示す", async () => {
  const options: DoctorOptions = {
    home: dir,
    repoDir: join(dir, "den"),
    reposFile: join(dir, "repos.json"),
    which: () => null,
    self: join(dir, "den/dist/den"),
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    socket: async () => {
      throw new Error("connect ENOENT");
    },
    http: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    configDir: dir,
  };
  const rules = async () => (await doctor(options)).find((item) => item.kind === "rules")!;
  await mkdir(join(dir, "command.switch"));
  expect(await rules()).toMatchObject({ ok: false, detail: expect.stringMatching(/^標準フィルター: .*command\.switch を読めません（E[A-Z]+）$/), fix: "~/command.switch を読めるようにする（要らなければ消す）" });
  await rm(join(dir, "command.switch"), { recursive: true });
  await Bun.write(join(dir, "command.switch"), "off docker\n");
  await Bun.write(join(dir, "filter.toml"), `[[rule]]\nid = "my-docker"\nextends = "docker"\nsuffix = "（自前）"\n[[rule.when]]\ncommand = "docker"\n`);
  expect(await rules()).toMatchObject({
    ok: false,
    detail: "カスタムフィルター: :my-docker の extends の :docker は OFF にした標準フィルターです",
    fix: "~/filter.md で :my-docker の見出しを :docker の下から外して den filter build --user するか、~/command.switch から :docker の行を消す",
  });
});

test("den doctor: command.switch に標準フィルターにない :id があれば要対応にし、その行を消すよう案内する", async () => {
  const options: DoctorOptions = {
    home: dir,
    repoDir: join(dir, "den"),
    reposFile: join(dir, "repos.json"),
    which: () => null,
    self: join(dir, "den/dist/den"),
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    socket: async () => {
      throw new Error("connect ENOENT");
    },
    http: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    configDir: dir,
  };
  const rules = async () => (await doctor(options)).find((item) => item.kind === "rules")!;
  await Bun.write(join(dir, "command.switch"), "off :elevate\n");
  expect(await rules()).toMatchObject({ ok: true, detail: expect.stringContaining("（ほかに OFF 1 件）") });
  await Bun.write(join(dir, "command.switch"), "off :elevate\noff :gone-away\noff no-such\n");
  expect(await rules()).toMatchObject({
    ok: false,
    detail: "標準フィルター: ~/command.switch の :gone-away、:no-such は標準フィルターにありません",
    fix: "~/command.switch から :gone-away、:no-such の行を消す（den filter で今の標準フィルターの :id を見られる）",
  });
  // den filter も 1 で終わる
  const err: string[] = [];
  expect(await runRules([], { configDir: dir, out: () => undefined, err: (text) => err.push(text) })).toBe(1);
  expect(err).toEqual([`標準フィルター: ${join(dir, "command.switch")} の :gone-away、:no-such は標準フィルターにありません`]);
  await Bun.write(join(dir, "command.switch"), "off :elevate\n");
  expect(await rules()).toMatchObject({ ok: true });
});

test("付いてくるルールの頭の source は、今の rules/filter.md の頭のハッシュ（den filter build が [context] を作り直さない）", () => {
  expect(readRuleFile(BUNDLED_RULES)?.source).toBe(contextSource(BUNDLED_EXAMPLES));
});

test("前の名前の den rules は知らないコマンドで、使い方を出して 2 で終わる。den filter は今の名前", async () => {
  await Bun.write(join(dir, "filter.md"), USER_MD);
  await Bun.write(join(dir, "filter.toml"), USER_TOML);
  const run = async (command: string, args: string[]) => {
    const proc = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), command, ...args], { env: { ...process.env, DEN_CONFIG_DIR: dir, DEN_DEV: "" }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  };
  for (const args of [[], ["--check"], ["build"]]) {
    const old = await run("rules", args);
    expect(old.code).toBe(2);
    expect(old.stdout).toBe("");
    expect(old.stderr).toStartWith("使い方:\n");
  }
  expect((await run("filter", [])).code).toBe(0);
  expect((await run("filter", ["--check"])).code).toBe(0);
  expect((await run("filter", ["--nope"])).stderr).toContain("den filter build [--user]");
}, 30_000); // 起動を 6 回くり返すので、負荷が高いと 5 秒を超える

// den filter build

/** 差し替えた `claude -p`。プロンプトを `prompts` に残し、`replies` を順に返す。 */
function fakePrint(replies: string[]): { print: PrintExec; prompts: string[] } {
  const prompts: string[] = [];
  const print: PrintExec = async (_args, input) => {
    prompts.push(input);
    const stdout = replies.shift();
    if (stdout === undefined) throw new Error("プロンプトが多すぎます");
    return { code: 0, stdout, stderr: "" } satisfies ExecResult;
  };
  return { print, prompts };
}

const noHelp = async (): Promise<ExecResult> => ({ code: 127, stdout: "", stderr: "" });

const RULE_RUN_OLD = '[[rule]]\nid = "toolbox-run"\nkind = "command"\nunwrap = "elevated"\ntext = ["toolbox を起こした"]\ntags = ["claude"]\n[[rule.when]]\ncommand = "toolbox"';
const RULE_RUN_NEW = USER_TOML.slice(USER_TOML.indexOf('[[rule]]\nid = "toolbox-run"'), USER_TOML.indexOf('[[rule]]\nid = "toolbox-config"')).trim();
const RULE_CONFIG = USER_TOML.slice(USER_TOML.indexOf('[[rule]]\nid = "toolbox-config"')).trim();
const HEAD = 'version = 0\n\n[context]\nown = "cognitom/den"\n\n[grammar.toolbox]\nvalues = []';
const CURRENT = `${HEAD}\n\n${RULE_RUN_OLD}\n`;
const NEXT = `${HEAD}\n\n${RULE_RUN_NEW}\n\n${RULE_CONFIG}\n`;

test("build: 読めないバージョンはパーサのエラーを添えて直させ、変わった項目だけを比べさせ、新しい方がよいときだけ入れ替える。今のバージョンにない項目はそのまま採る", async () => {
  const judge = '{"item": "rule toolbox-run", "choice": "new", "reason": "見出しの文を作れる"}';
  const { print, prompts } = fakePrint(["[[rule]\nid = 1", `\`\`\`toml\n${NEXT}\`\`\``, judge]);
  const result = await buildRules({ examples: USER_MD, current: CURRENT, user: true, all: true, rounds: 1, print, help: noHelp });
  expect(prompts).toHaveLength(3);
  // 作らせるプロンプトに、rules/convert.md のプロンプト・例の一覧・今のバージョンを渡す
  expect(prompts[0]).toContain("あなたは、フィルター定義から den のフィルターのルールのファイル（TOML）を作る係です");
  // 渡すのは「## プロンプト」の節から後ろだけ（比べるプロンプトも同じ）
  expect(prompts[0]!.startsWith("## プロンプト\n")).toBe(true);
  expect(prompts[0]).not.toContain("## 回し方");
  expect(prompts[2]!.startsWith("## プロンプト\n")).toBe(true);
  expect(prompts[2]).toContain("あなたは、den のフィルターのルールのファイル（TOML）の項目を比べる係です");
  expect(prompts[0]).toContain("toolbox run cognitom/den#263");
  expect(prompts[0]).toContain(RULE_RUN_OLD);
  // 読めなければ、パーサのエラーを添えて直させる
  expect(prompts[1]).toContain("パーサのエラー");
  expect(prompts[1]).toContain("TOML としてパースできるように修正したものを出力してください");
  // 全体を作るプロンプトには、全体の節だけを渡す
  expect(prompts[0]).toContain("### 全体を作るとき");
  expect(prompts[0]).not.toContain("### 差分で作るとき");
  // 比べるのは変わった項目だけ（同じ文法、今のバージョンにないルールは比べない）
  expect(prompts[2]).toContain("あなたは、den のフィルターのルールのファイル（TOML）の項目を比べる係です");
  expect(prompts[2]).toContain("### rule toolbox-run");
  expect(prompts[2]).not.toContain("### grammar toolbox");
  expect(prompts[2]).not.toContain("### rule toolbox-config");
  expect(result.judgments).toEqual([
    { round: 1, item: "rule toolbox-config", choice: "new", reason: "今のバージョンにないので採った" },
    { round: 1, item: "rule toolbox-run", choice: "new", reason: "見出しの文を作れる" },
  ]);
  const set = loadRules(BUNDLED_RULES, { source: result.toml!, path: "x" });
  expect(checkExamples(parseExamples(USER_MD), set, set.userContext!).failures).toEqual([]);
});

test("build: 比べる係が前のバージョンを選んだ項目、返事のない項目は前のバージョンを残し、新しいバージョンにない項目も残す", async () => {
  const current = `${HEAD}\n\n${RULE_RUN_OLD}\n\n${RULE_CONFIG}\n`;
  const next = `${HEAD}\n\n${RULE_RUN_NEW}\n`;
  const { print } = fakePrint([next, '{"item": "rule toolbox-run", "choice": "old", "reason": "前のバージョンで足りる"}']);
  const result = await buildRules({ examples: USER_MD, current, user: true, all: true, rounds: 1, print, help: noHelp });
  expect(splitItems(result.toml!).order).toEqual(["grammar toolbox", "rule toolbox-run", "rule toolbox-config"]);
  expect(unstamped(splitItems(result.toml!).items.get("rule toolbox-run")!.text)).toBe(RULE_RUN_OLD);
  expect(result.judgments).toEqual([{ round: 1, item: "rule toolbox-run", choice: "old", reason: "前のバージョンで足りる" }]);
  // 例の一覧にない :id のルールは落とす
  const gone = '[[rule]]\nid = "gone"\nkind = "command"\nunwrap = "elevated"\ntext = ["x"]\n[[rule.when]]\ncommand = "gone"';
  const dropped = await buildRules({ examples: USER_MD, current: `${current}\n${gone}\n`, user: true, all: true, rounds: 1, print: fakePrint([next, '{"item": "rule toolbox-run", "choice": "old", "reason": "前のバージョンで足りる"}']).print, help: noHelp });
  expect(splitItems(dropped.toml!).order).toEqual(["grammar toolbox", "rule toolbox-run", "rule toolbox-config"]);
  expect(dropped.judgments).toContainEqual({ round: 1, item: "rule gone", choice: "new", reason: "フィルター定義にないフィルターのルールなので落とした" });
  const silent = await buildRules({ examples: USER_MD, current, user: true, all: true, rounds: 1, print: fakePrint([next, "わかりません"]).print, help: noHelp });
  expect(silent.judgments).toEqual([{ round: 1, item: "rule toolbox-run", choice: "old", reason: "判定がないので今のバージョンを残した" }]);
});

/** `source` の行を外したもの。 */
const unstamped = (text: string) => text.replace(/^source = .*\n/gm, "");
/** AI を呼ばない build（呼べば投げる）。 */
const quiet = (examples: string, current: string, user = true) => buildRules({ examples, current, user, rounds: 1, print: fakePrint([]).print, help: noHelp });
/** 見本のルールにハッシュを付けたもの（`toolbox invite` の文法を足しておく）。 */
const STAMPED = (await quiet(USER_MD, USER_TOML.replace("[grammar.toolbox]\nvalues = []", '[grammar.toolbox]\nvalues = []\n\n[grammar."toolbox invite"]\nvalues = []'))).toml!;
const CONFIG_MD = "```\ntoolbox invite cognitom/den\n```";

test("build: ハッシュのない今のバージョンから始めると、何も作り直さずにハッシュだけを書く。もう一度回しても変わらない", async () => {
  const result = await quiet(USER_MD, USER_TOML);
  expect(result.judgments).toEqual([]);
  expect(unstamped(result.toml!)).toBe(USER_TOML);
  const items = splitItems(result.toml!);
  expect(items.order.filter((name) => name.startsWith("rule ")).map((name) => items.items.get(name)!.source)).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/), expect.stringMatching(/^[0-9a-f]{16}$/)]);
  expect(items.header).toMatch(/^version = 0\nsource = "[0-9a-f]{16}"$/m);
  // [context] のないファイルには [context] を足さない（付いてくる [context] で確かめる）
  const bare = (await quiet(USER_MD, USER_TOML.replace('[context]\nown = "cognitom/den"\nrepos = []\n', ""))).toml!;
  expect(bare).not.toContain("[context]");
  expect(loadRules(BUNDLED_RULES, { source: bare, path: "x" }).userContext).toBeNull();
  expect((await quiet(USER_MD, result.toml!)).toml).toBe(result.toml);
  // ハッシュを書いても、ルールは同じに読める
  const set = loadRules(BUNDLED_RULES, { source: result.toml!, path: "x" });
  expect(set.problems).toEqual([]);
  expect(checkExamples(parseExamples(USER_MD), set, set.userContext!).failures).toEqual([]);
});

/** 「## ラッパー」に `toolbox run` を書いた見本。 */
const WRAPPER_MD = `${USER_MD}\n## ラッパー\n\n### toolbox run\n\`\`\`\ntoolbox run npm install -g mocha\n\`\`\`\n> \`npm install -g mocha\` を見る\n`;

test("例の一覧の「## ラッパー」を読む。例のないもの、内容の引用のないもの、ラッパーで始まらない例、ほかの見出しは問題にする", () => {
  const list = parseExamples(WRAPPER_MD);
  expect(list.problems).toEqual([]);
  expect(list.entries.map((entry) => entry.id)).toEqual(["toolbox-run", "toolbox-config"]);
  const line = WRAPPER_MD.split("\n").indexOf("toolbox run npm install -g mocha");
  expect(list.wrappers).toEqual([{ name: "toolbox run", line: line - 1, examples: [{ command: "toolbox run npm install -g mocha", inner: "npm install -g mocha", line }] }]);
  const broken = parseExamples("## ラッパー\n\n### toolbox run\n\n### devbox run\n```\ndevbox run ls\n```\n\n### box exec\n```\nother exec ls\n```\n> `ls` を見る\n\n### x [shell] :x\n");
  expect(broken.problems.map((problem) => problem.message)).toEqual([
    "「## ラッパー」の中の見出しは ### <ラッパー>（toolbox run など）です",
    "ラッパー toolbox run の下に、例のコマンドがありません",
    "ラッパーの例のすぐ下に、内側として見るコマンドを「> `<コマンド>` を見る」と書いてください",
    "ラッパーの例が box exec で始まっていません",
  ]);
});

test("build --user: 「## ラッパー」から wrappers を書き、2 語のラッパーの内容に標準フィルターが効く。節を消せば wrappers も消す", async () => {
  // 作り直すルールはないので、AI は呼ばない（呼べば投げる）
  const result = await quiet(WRAPPER_MD, STAMPED);
  expect(result.toml).toContain('wrappers = ["toolbox run"]');
  const set = withUser(result.toml!);
  expect(set.problems).toEqual([]);
  expect(set.wrappers).toEqual(["toolbox run"]);
  // 内容の npm install -g に標準フィルターの「パッケージを入れた」が効く（ラッパーそのものに当たるカスタムフィルターも出る）
  expect(live(set, "npm install -g mocha")).toEqual(["パッケージを入れた（npm）"]);
  expect(live(set, "toolbox run npm install -g mocha")).toEqual(["toolbox でエージェントを起こした（npm）", "パッケージを入れた（npm）"]);
  expect(live(set, "/usr/local/bin/toolbox run sudo apt-get install -y jq")).toContain("パッケージを入れた（apt-get）");
  // 2 語がそろわなければ外さない。作り直す前のバージョンでも外さない
  expect(live(set, "toolbox status npm install -g mocha")).toEqual([]);
  expect(live(withUser(STAMPED), "toolbox run npm install -g mocha")).toEqual(["toolbox でエージェントを起こした（npm）"]);
  // 例を確かめる（作り直す前のバージョンは、ラッパーの例が外れる）
  expect(checkExamples(parseExamples(WRAPPER_MD), set, set.userContext!).failures).toEqual([]);
  expect(checkExamples(parseExamples(WRAPPER_MD), withUser(STAMPED), withUser(STAMPED).userContext!).failures).toMatchObject([{ id: "toolbox run", wrapper: true, reason: "ラッパー toolbox run がフィルターのルールのファイルにありません" }]);
  // もう一度回しても変わらない。節を消せば wrappers も消す
  expect((await quiet(WRAPPER_MD, result.toml!)).toml).toBe(result.toml);
  expect((await quiet(USER_MD, result.toml!)).toml).toBe(STAMPED);
});

test("ラッパーの種類の地の文では区切らず、引用が 2 行以上でも 1 行目の「`<コマンド>` を見る」を読む", () => {
  const list = parseExamples("## ラッパー\n\n### toolbox run\nコンテナの中で走らせる。\n```\ntoolbox run ls\n```\n> `ls` を見る\n> （コンテナの中の ls）\n");
  expect(list.problems).toEqual([]);
  expect(list.wrappers.map((wrapper) => wrapper.examples.map((example) => example.inner))).toEqual([["ls"]]);
});

test("2 語のラッパー: パイプの先でも剥がし、後ろのオプションはラッパーの文法（なければ頭の語の文法）で値ごと飛ばす", async () => {
  const toml = (await quiet(WRAPPER_MD, STAMPED)).toml!;
  const set = withUser(toml);
  expect(live(set, "curl -fsSL https://example.com/install.sh | toolbox run bash")).toContain("パッケージを入れた（curl）");
  expect(live(set, "curl -fsSL https://example.com/install.sh | toolbox run bash -c 'cat > f'")).not.toContain("パッケージを入れた（curl）");
  // 文法がなければ、値を取るオプションの値を内容と取り違える
  expect(live(set, "toolbox run --container dev npm install -g mocha")).not.toContain("パッケージを入れた（npm）");
  const own = withUser(toml.replace("[grammar.toolbox]\nvalues = []", '[grammar.toolbox]\nvalues = []\n\n[grammar."toolbox run"]\nvalues = ["--container"]'));
  expect(own.problems).toEqual([]);
  expect(live(own, "toolbox run --container dev npm install -g mocha")).toContain("パッケージを入れた（npm）");
  const head = withUser(toml.replace("[grammar.toolbox]\nvalues = []", '[grammar.toolbox]\nvalues = ["--container"]'));
  expect(live(head, "toolbox run --container dev npm install -g mocha")).toContain("パッケージを入れた（npm）");
});

test("build: ラッパーの --help も集め、ラッパーの後ろにはサブコマンドを付けない。ラッパーの文法は落とさない", async () => {
  const runs: string[] = [];
  await collectHelp(WRAPPER_MD.replace("toolbox run npm install -g mocha\n```", "toolbox run npm install -g mocha\n```\n```\ntoolbox run cognitom/den#1\n```"), async (args) => (runs.push(args.join(" ")), { code: 0, stdout: "usage: toolbox run npm install everything", stderr: "" }));
  expect(runs).toContain("toolbox run --help");
  expect(runs.some((run) => run.startsWith("toolbox run npm"))).toBe(false);
  // 差分では、今のバージョンにないラッパーの文法を足させる（ラッパーだけでは作り直さない）
  const { print, prompts } = fakePrint([`${HEAD}\n\n[grammar."toolbox run"]\nvalues = ["--container"]\n\n${RULE_CONFIG}\n`]);
  const result = await buildRules({ examples: WRAPPER_MD.replace("toolbox invite cognitom/den", "toolbox invite cognitom/den other"), current: STAMPED, user: true, rounds: 1, print, help: noHelp });
  expect(prompts[0]).toContain("- ラッパーの文法（今のバージョンにないので足す）: toolbox run");
  expect(splitItems(result.toml!).order).toContain('grammar toolbox run');
  expect(live(withUser(result.toml!), "toolbox run --container dev npm install -g mocha")).toContain("パッケージを入れた（npm）");
});

test("build: ラッパーを足す・消すだけでは、剥がし方のハッシュが変わらず、AI を呼ばない", async () => {
  // 1 語のラッパー（例の toolbox のコマンドがみな、その語で始まる）
  const single = USER_MD.replace("## toolbox", "## ラッパー\n\n### toolbox\n```\ntoolbox npm install -g mocha\n```\n> `npm install -g mocha` を見る\n\n## toolbox");
  const result = await quiet(single, STAMPED);
  expect(readRuleFile(result.toml!)?.wrappers).toEqual(["toolbox"]);
  const list = parseExamples(single);
  expect(unwrapSource(list, withUser(result.toml!).unwraps.get("elevated")!)).toBe(unwrapSource(list, withUser(STAMPED).unwraps.get("elevated")!));
  expect((await quiet(USER_MD, result.toml!)).toml).toBe(STAMPED);
});

test("build: wrappers は TOML として読んで書き直す。コメントの ] や何行かの並びでも壊さず、表の中の wrappers には触らない", () => {
  const toml = 'version = 0\nwrappers = [ # 足した ]\n  "nope",\n] # ]\n\n[context]\nown = "cognitom/den"\nrepos = []\n\n[grammar.x]\nwrappers = ["keep"]\n';
  const next = withWrappers(toml, ["toolbox run"]);
  expect(Bun.TOML.parse(next)).toEqual({ version: 0, wrappers: ["toolbox run"], context: { own: "cognitom/den", repos: [] }, grammar: { x: { wrappers: ["keep"] } } });
  expect(Bun.TOML.parse(withWrappers(toml, []))).toEqual({ version: 0, context: { own: "cognitom/den", repos: [] }, grammar: { x: { wrappers: ["keep"] } } });
  // 上の階に wrappers がなければ、表の中のものは消さずに足す
  const inner = '[context]\nown = "x"\nwrappers = ["keep"]\n';
  expect(Bun.TOML.parse(withWrappers(inner, ["a b"]))).toEqual({ wrappers: ["a b"], context: { own: "x", wrappers: ["keep"] } });
  expect(withWrappers(inner, [])).toBe(inner);
});

test("build: AI のバージョンに書いた wrappers は、例の一覧のラッパーに書き直す", async () => {
  const made = `version = 0\nwrappers = [\n  "nope",\n]\n\n[context]\nown = "cognitom/den"\nrepos = []\n\n[grammar.toolbox]\nvalues = []\n\n${RULE_RUN_NEW}\n\n${RULE_CONFIG}\n`;
  const result = await buildRules({ examples: WRAPPER_MD, current: null, user: true, rounds: 1, print: fakePrint([made]).print, help: noHelp });
  expect(result.toml).not.toContain("nope");
  expect(readRuleFile(result.toml!)?.wrappers).toEqual(["toolbox run"]);
  expect(live(withUser(result.toml!), "toolbox run npm install -g mocha")).toContain("パッケージを入れた（npm）");
});

test("build: 付いてくるルールにハッシュを付けても、例はすべて合い、落ちるのは使われないコマンドの文法だけ", async () => {
  // 付いてくる TOML の文面に頼らないよう、ハッシュを外し、使われないコマンドの文法を 1 つ足してから始める
  const unhashed = BUNDLED_RULES.replace(/^source = "[0-9a-f]+"\n/gm, "") + '\n[grammar.unusedcmd]\nvalues = ["-x"]\n';
  const result = await quiet(BUNDLED_EXAMPLES, unhashed, false);
  expect(result.judgments.every((item) => item.item.startsWith("grammar ") && item.reason === "どこからも使われないので落とした")).toBe(true);
  expect(result.judgments.map((item) => item.item)).toContain("grammar unusedcmd");
  // 落ちた文法の頭のコマンドは、ルールの条件にも剥がし方にも出ない
  const heads = new Set([...bundled.rules.flatMap((rule) => rule.when.flatMap((when) => (Array.isArray(when.command) ? when.command : [when.command]))), ...[...bundled.unwraps.values()].flatMap((unwrap) => [...unwrap.prefixes, ...unwrap.elevators, ...unwrap.shells, ...unwrap.reread])]);
  const dropped = result.judgments.map((item) => item.item.slice("grammar ".length));
  expect(dropped.length).toBeGreaterThan(0);
  for (const name of dropped) expect(heads.has(name.split(" ")[0])).toBe(false);
  // ルールの sub より深い段の文法も、頭のコマンドが使われていれば残す
  for (const name of ["docker compose exec", "gcloud run", "gcloud run deploy"]) expect(dropped).not.toContain(name);
  const set = loadRules(result.toml!, null);
  expect(set.problems).toEqual([]);
  expect(checkExamples(parseExamples(BUNDLED_EXAMPLES), set).failures).toEqual([]);
  expect(set.rules.length).toBe(bundled.rules.length);
  expect((await quiet(BUNDLED_EXAMPLES, result.toml!, false)).toml).toBe(result.toml);
});

test("build: 例を足すと、その :id のルールと、その例に出るコマンドの文法だけを作り直して比べる", async () => {
  const examples = USER_MD.replace(CONFIG_MD, `${CONFIG_MD}\n\`\`\`\ntoolbox invite cognitom/polar\n\`\`\``);
  const made = [
    'version = 0\n\n[context]\nown = "someone/else"',
    '[grammar.toolbox]\nvalues = ["-v"]',
    '[grammar."toolbox invite"]\nvalues = []',
    "[grammar.unused]\nvalues = []",
    RULE_RUN_OLD,
    RULE_CONFIG.replace('fire = "done"', 'fire = "done"\nrequire = ["verb"]'),
  ].join("\n\n");
  const judge = ['{"item": "rule toolbox-config", "choice": "new", "reason": "よい"}', '{"item": "grammar toolbox", "choice": "old", "reason": "-v は値を取らない"}'].join("\n");
  const { print, prompts } = fakePrint([made, judge]);
  const result = await buildRules({ examples, current: STAMPED, user: true, rounds: 1, print, help: noHelp });
  expect(prompts).toHaveLength(2);
  // 作るプロンプトには、作り直す項目と、例の一覧の関わる所と、今のバージョンの関わる項目だけを渡す
  expect(prompts[0]).toContain("## 作り直す項目\n\n- rule toolbox-config（例が変わった）\n- 例に出るコマンドの文法: toolbox、toolbox invite");
  expect(prompts[0]).toContain("toolbox invite cognitom/polar");
  expect(prompts[0]).toContain("例の中の人格のリポジトリは cognitom/den。");
  expect(prompts[0]).not.toContain("toolbox run cognitom/den#263");
  expect(prompts[0]).not.toContain('id = "toolbox-run"');
  // 差分のプロンプトには、差分の節だけを渡す
  expect(prompts[0]).toContain("### 差分で作るとき");
  expect(prompts[0]).not.toContain("### 全体を作るとき");
  // 比べるのは、作り直す項目で変わったものだけ
  expect(prompts[1]).toContain("### rule toolbox-config");
  expect(prompts[1]).toContain("### grammar toolbox");
  expect(prompts[1]).not.toContain("### rule toolbox-run");
  expect(prompts[1]).not.toContain("### grammar unused");
  expect(result.judgments).toEqual([
    { round: 1, item: "grammar unused", choice: "new", reason: "今のバージョンにないので採った" },
    { round: 1, item: "grammar toolbox", choice: "old", reason: "-v は値を取らない" },
    { round: 1, item: "rule toolbox-config", choice: "new", reason: "よい" },
    { round: 1, item: "grammar unused", choice: "new", reason: "どこからも使われないので落とした" },
  ]);
  const before = splitItems(STAMPED);
  const after = splitItems(result.toml!);
  expect(after.order).toEqual(before.order);
  // ほかの項目と [context] は今のバージョンのまま
  expect(after.header).toBe(before.header);
  for (const name of ["grammar toolbox", "grammar toolbox invite", "rule toolbox-run"]) expect(after.items.get(name)!.text).toBe(before.items.get(name)!.text);
  expect(after.items.get("rule toolbox-config")!.text).toContain('require = ["verb"]');
  expect(after.items.get("rule toolbox-config")!.source).not.toBe(before.items.get("rule toolbox-config")!.source);
  // もう一度回しても、何も作り直さない
  expect((await quiet(examples, result.toml!)).toml).toBe(result.toml);
});

test("build: ハッシュは例がすべて合う項目に書く。外れる項目と作れなかった項目は古いままにし、次の build でまた作り直す", async () => {
  const configSource = (toml: string) => splitItems(toml).items.get("rule toolbox-config")!.source;
  // 今のバージョンを残しても、新旧が同じでも、例が合えば新しいハッシュを書く
  const examples = USER_MD.replace(CONFIG_MD, `${CONFIG_MD}\n\`\`\`\ntoolbox invite cognitom/polar\n\`\`\``);
  const changed = RULE_CONFIG.replace('fire = "done"', 'fire = "done"\nrequire = ["verb"]');
  const kept = await buildRules({ examples, current: STAMPED, user: true, rounds: 1, print: fakePrint([changed, '{"item": "rule toolbox-config", "choice": "old", "reason": "前のバージョンで足りる"}']).print, help: noHelp });
  expect(unstamped(kept.toml!)).toBe(unstamped(STAMPED));
  expect(configSource(kept.toml!)).not.toBe(configSource(STAMPED));
  expect((await quiet(examples, kept.toml!)).toml).toBe(kept.toml);
  const same = await buildRules({ examples, current: STAMPED, user: true, rounds: 1, print: fakePrint([RULE_CONFIG]).print, help: noHelp });
  expect(same.toml).toBe(kept.toml);
  // 今のバージョンが新しい例に合わず、比べる係も今のバージョンを残せば、ハッシュは古いまま
  const joined = USER_MD.replace(CONFIG_MD, `${CONFIG_MD}\n\`\`\`\ntoolbox join cognitom/polar\n\`\`\``);
  const failing = await buildRules({ examples: joined, current: STAMPED, user: true, rounds: 1, print: fakePrint([changed, '{"item": "rule toolbox-config", "choice": "old", "reason": "前のバージョンで足りる"}']).print, help: noHelp });
  expect(failing.toml).toBe(STAMPED);
  await expect(quiet(joined, failing.toml!)).rejects.toThrow("プロンプトが多すぎます");
  // 今のバージョンにないルールが例に合わなければ、空のハッシュにして次の build でまた作り直す
  const added = `${USER_MD}\n### toolbox を止めた [shell] :toolbox-stop\n\`\`\`\ntoolbox stop\n\`\`\`\n`;
  const stop = '[[rule]]\nid = "toolbox-stop"\nkind = "command"\nunwrap = "elevated"\ntext = ["止めた"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "toolbox"\nsub = ["stop"]';
  const wrong = await buildRules({ examples: added, current: STAMPED, user: true, rounds: 1, print: fakePrint([stop]).print, help: noHelp });
  expect(splitItems(wrong.toml!).items.get("rule toolbox-stop")!.source).toBe("");
  await expect(quiet(added, wrong.toml!)).rejects.toThrow("プロンプトが多すぎます");
  const failed = await buildRules({ examples, current: STAMPED, user: true, rounds: 1, print: fakePrint(["[[rule]", "[[rule]", "[[rule]"]).print, help: noHelp });
  expect(failed.skipped).toEqual([1]);
  expect(failed.toml).toBe(STAMPED);
});

test("build: 例を消すと、ルールを落とし、使われなくなったコマンドの文法も落とす（AI は呼ばない）", async () => {
  const examples = USER_MD.slice(0, USER_MD.indexOf("### toolbox の設定を変更"));
  const result = await quiet(examples, STAMPED);
  expect(result.judgments).toEqual([{ round: 0, item: "rule toolbox-config", choice: "new", reason: "フィルター定義にないフィルターのルールなので落とした" }]);
  // toolbox はまだ使われているので、その下の段の文法も残す
  expect(splitItems(result.toml!).order).toEqual(["grammar toolbox", "grammar toolbox invite", "rule toolbox-run"]);
  const none = await quiet(USER_MD.slice(0, USER_MD.indexOf("## toolbox")), STAMPED);
  expect(none.judgments.map((item) => item.item)).toEqual(["rule toolbox-run", "rule toolbox-config", "grammar toolbox", "grammar toolbox invite"]);
});

test("build: ほかのルールの、今のバージョンで合っていた例を外す文法の変更は採らない", async () => {
  const toml = [
    "version = 0",
    '[unwrap.elevated]\nprefixes = ["env"]',
    '[grammar.tool]\nvalues = ["-R"]',
    '[[rule]]\nid = "run"\nkind = "command"\nunwrap = "elevated"\ntext = ["{target} を走らせた"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "tool"\nsub = ["run"]\n[rule.take]\ntarget = [{ arg = 1 }]',
    '[[rule]]\nid = "stop"\nkind = "command"\nunwrap = "elevated"\ntext = ["止めた"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "tool"\nsub = ["stop"]',
  ].join("\n\n");
  const examples = "## x\n\n### t を走らせた [shell] :run\n```\ntool -R x run t\n```\n\n### 止めた [shell] :stop\n```\ntool stop\n```\n";
  const stamped = (await quiet(examples, toml, false)).toml!;
  // -R が値を取らない文法にすると、:run の例が外れる
  const reply = "[grammar.tool]\nvalues = []\n\n" + toml.slice(toml.indexOf('[[rule]]\nid = "stop"'));
  const { print, prompts } = fakePrint([reply, '{"item": "grammar tool", "choice": "new", "reason": "値を取らない"}']);
  const result = await buildRules({ examples: examples.replace("tool stop\n", "tool stop\n```\n```\ntool -R x stop\n"), current: stamped, user: false, rounds: 1, print, help: noHelp });
  expect(prompts[0]).not.toContain("tool -R x run t");
  expect(splitItems(result.toml!).items.get("grammar tool")!.text).toBe('[grammar.tool]\nvalues = ["-R"]');
  expect(result.judgments).toContainEqual({ round: 1, item: "grammar tool", choice: "old", reason: "今のバージョンで通っていた例が検証エラーになるので今のバージョンに戻した（値を取らない）" });
  expect(checkExamples(parseExamples(examples), loadRules(result.toml!, null)).failures).toEqual([]);
});

test("build: 複数行の配列があっても source を重ねて書かない。読めるバージョンを作れなければ書き出さない", async () => {
  // 複数行の配列の中の [ の行を表の見出しとみなさず、source を重ねて書かない
  const multi = USER_TOML.replace('text = ["toolbox でエージェントを起こした（{target}）"]', 'text = [\n  "toolbox でエージェントを起こした（{target}）",\n]').replace('id = "toolbox-run"', 'id = "toolbox-run"\ntags_note = [\n  ["x"],\n]\nsource = "old"');
  const result = await buildRules({ examples: USER_MD, current: null, user: true, rounds: 1, print: fakePrint([multi]).print, help: noHelp });
  expect(result.toml).not.toBeNull();
  expect(result.toml!.match(/^source = /gm)!.length).toBe(3);
  expect(result.toml).not.toContain('source = "old"');
  // 読めるバージョンを作れなければ書き出さない
  const out: string[] = [];
  await Bun.write(join(dir, "filter.md"), USER_MD);
  await Bun.write(join(dir, "filter.toml"), "[[rule]\n");
  const code = await runRules(["build", "--user"], { configDir: dir, repoDir: dir, out: () => undefined, err: (text) => out.push(text), print: fakePrint(["[[rule]", "[[rule]", "[[rule]"]).print, help: noHelp });
  expect(code).toBe(1);
  expect(await Bun.file(join(dir, "filter.toml")).text()).toBe("[[rule]\n");
});

test("build: [context] のないファイルでは頭を作り直さない", async () => {
  const bare = (await quiet(USER_MD, USER_TOML.replace('[context]\nown = "cognitom/den"\nrepos = []\n', ""))).toml!;
  const moved = USER_MD.replace("cognitom/den。", "cognitom/polar。");
  expect((await quiet(moved, bare)).toml).toBe(bare);
});

test("build: 例が別の種類に移れば作り直す", async () => {
  const moved = USER_MD.replace("### toolbox の設定を変更", "## toolbox の設定\n\n### toolbox の設定を変更");
  const print = fakePrint([RULE_CONFIG.replace('fire = "done"', 'fire = "done"\nrequire = ["verb"]'), '{"item": "rule toolbox-config", "choice": "new", "reason": "よい"}']);
  const result = await buildRules({ examples: moved, current: STAMPED, user: true, rounds: 1, print: print.print, help: noHelp });
  expect(print.prompts[0]).toContain("- rule toolbox-config（例が変わった）");
  expect(print.prompts[0]).toContain("## toolbox の設定");
  expect(splitItems(result.toml!).items.get("rule toolbox-config")!.text).toContain('require = ["verb"]');
});

test("build: 差分では、作り直すルールの判定が読む文法と same の先も、今のバージョンとして渡して作り直す", async () => {
  const toml = [
    "version = 0",
    '[unwrap.elevated]\nprefixes = ["env"]',
    "[grammar.docker]\nvalues = []",
    '[grammar."docker run"]\nbooleans = ["--privileged"]\nstop = true',
    '[grammar."docker container run"]\nsame = "docker run"',
    '[[rule]]\nid = "privileged"\nkind = "command"\nunwrap = "elevated"\ntext = ["x"]\ntags = ["docker"]\n[[rule.when]]\ncommand = "docker"\nsub = ["run"]\ncheck = "docker-run-privileged"',
  ].join("\n\n");
  const examples = "## x\n\n### x [docker] :privileged\n```\ndocker run --privileged alpine\n```\n";
  const stamped = (await quiet(examples, toml, false)).toml!;
  const reply = '[grammar."docker run"]\nbooleans = ["--privileged", "--rm"]\nstop = true\n\n[grammar."docker container run"]\nsame = "docker run"';
  const { print, prompts } = fakePrint([reply, '{"item": "grammar docker run", "choice": "new", "reason": "--rm も値を取らない"}']);
  const result = await buildRules({ examples: examples.replace("alpine\n", "alpine\n```\n```\ndocker run --privileged busybox\n"), current: stamped, user: false, rounds: 1, print, help: noHelp });
  expect(prompts[0]).toContain('[grammar."docker container run"]');
  expect(prompts[0]).toContain("- 例に出るコマンドの文法: docker、docker container run、docker run");
  expect(splitItems(result.toml!).items.get("grammar docker run")!.text).toContain('"--rm"');
});

test("build: 使われない文法を落とす。条件・剥がし方・same・コードの判定が読む文法と、使われるコマンドの下の段の文法は残す", async () => {
  const toml = [
    "version = 0",
    '[unwrap.elevated]\nprefixes = ["env"]\nelevators = ["sudo"]\nshells = ["sh"]',
    "[grammar.env]\nvalues = []",
    "[grammar.sudo]\nvalues = []",
    '[grammar.sh]\nsame = "bash"',
    "[grammar.bash]\nvalues = []",
    "[grammar.docker]\nvalues = []",
    '[grammar."docker run"]\nvalues = []',
    '[grammar."docker container run"]\nsame = "docker run"',
    '[grammar."docker exec"]\nvalues = []',
    '[grammar."git push"]\nvalues = []',
    "[grammar.unused]\nvalues = []",
    '[[rule]]\nid = "privileged"\nkind = "command"\nunwrap = "elevated"\ntext = ["x"]\n[[rule.when]]\ncommand = "docker"\ncheck = "docker-run-privileged"',
    '[[rule]]\nid = "push"\nkind = "github"\nunwrap = "elevated"\ntext = ["x"]\n[[rule.when]]\ncommand = "git"\nsub = [["push", "send"]]',
  ].join("\n\n");
  const examples = "## x\n\n### x [docker] :privileged\n```\ndocker run --privileged alpine\n```\n\n### x [github] :push\n```\ngit push\n```\n";
  const result = await quiet(examples, toml, false);
  expect(result.judgments.map((item) => item.item)).toEqual(["grammar unused"]);
  expect(splitItems(result.toml!).order).toEqual([
    "unwrap elevated",
    "grammar env",
    "grammar sudo",
    "grammar sh",
    "grammar bash",
    "grammar docker",
    "grammar docker run",
    "grammar docker container run",
    "grammar docker exec",
    "grammar git push",
    "rule privileged",
    "rule push",
  ]);
  // 利用者のルールでは、付いてくる文法と同じ名前の文法も落とす（読まれない）
  const user = await quiet(USER_MD, USER_TOML.replace("[grammar.toolbox]\nvalues = []", "[grammar.toolbox]\nvalues = []\n\n[grammar.sudo]\nvalues = []"));
  expect(user.judgments).toEqual([{ round: 0, item: "grammar sudo", choice: "new", reason: "付いてくる文法と同じ名前なので落とした" }]);
});

test("build: 例の一覧の頭が変われば [context] を、剥がす語で始まる例が変われば剥がし方を作り直す", async () => {
  const toml = [
    'version = 0\n\n[context]\nown = "cognitom/den"',
    '[unwrap.elevated]\nprefixes = ["env"]\nelevators = ["sudo"]',
    "[grammar.sudo]\nvalues = []",
    "[grammar.toolbox]\nvalues = []",
    '[[rule]]\nid = "toolbox-run"\nkind = "command"\nunwrap = "elevated"\ntext = ["x"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "toolbox"',
  ].join("\n\n");
  const examples = "例の中の人格のリポジトリは cognitom/den。\n\n## x\n\n### x [shell] :toolbox-run\n```\ntoolbox run\n```\n";
  const stamped = (await quiet(examples, toml, false)).toml!;
  const wrapped = examples.replace("toolbox run\n", "toolbox run\n```\n```\nsudo toolbox run\n");
  const reply = '[unwrap.elevated]\nprefixes = ["env", "nice"]\nelevators = ["sudo"]\n\n[[rule]]\nid = "toolbox-run"\nkind = "command"\nunwrap = "elevated"\ntext = ["x"]\ntags = ["shell"]\n[[rule.when]]\ncommand = "toolbox"';
  const unwrapping = fakePrint([reply, '{"item": "unwrap elevated", "choice": "new", "reason": "nice"}']);
  const changed = await buildRules({ examples: wrapped, current: stamped, user: false, rounds: 1, print: unwrapping.print, help: noHelp });
  expect(unwrapping.prompts[0]).toContain("- rule toolbox-run（例が変わった）\n- unwrap elevated\n- 例に出るコマンドの文法: sudo、toolbox");
  expect(splitItems(changed.toml!).items.get("unwrap elevated")!.text).toContain('"nice"');
  const moved = examples.replace("cognitom/den。", "cognitom/polar。");
  // own と repos のそろわない [context] は採らず、ハッシュも古いまま
  const partial = await buildRules({ examples: moved, current: stamped, user: false, rounds: 1, print: fakePrint(['version = 0\n\n[context]\nown = "cognitom/polar"']).print, help: noHelp });
  expect(partial.toml).toBe(stamped);
  const contexting = fakePrint(['version = 0\n\n[context]\nown = "cognitom/polar"\nrepos = []']);
  const context = await buildRules({ examples: moved, current: stamped, user: false, rounds: 1, print: contexting.print, help: noHelp });
  expect(contexting.prompts[0]).toContain("## 作り直す項目\n\n- [context]");
  expect(splitItems(context.toml!).header).toMatch(/own = "cognitom\/polar"/);
  expect((await quiet(moved, context.toml!, false)).toml).toBe(context.toml);
});

test("build: 返事の前置きや後書きがあっても、最初の ```toml の囲みの中を読む。囲みがなければ全体", () => {
  expect(tomlOf("作りました。\n\n```toml\nversion = 0\n```\n\n以上です。")).toBe("version = 0\n");
  expect(tomlOf("前置き\n```\nversion = 1\n```")).toBe("version = 1\n");
  expect(tomlOf("```sh\nls\n```\n```toml\nversion = 2\n```")).toBe("version = 2\n");
  expect(tomlOf("version = 3")).toBe("version = 3\n");
});

test("build: 2 回直させても読めなければ、その回は飛ばす。--rounds の回数だけ回す", async () => {
  const { print, prompts } = fakePrint(["[[rule]", "[[rule]", "[[rule]", NEXT]);
  const result = await buildRules({ examples: USER_MD, current: null, user: true, rounds: 2, print, help: noHelp });
  expect(prompts).toHaveLength(4);
  expect(result.skipped).toEqual([1]);
  // 今のバージョンがなければ、作ったバージョンをそのまま採り、ハッシュを書く
  expect(unstamped(result.toml!)).toBe(NEXT);
  expect((await quiet(USER_MD, result.toml!)).toml).toBe(result.toml);
  expect(result.judgments.map((item) => item.item)).toEqual(["grammar toolbox", "rule toolbox-run", "rule toolbox-config"]);
});

test("build --user: 利用者の TOML と判定の理由を書き出し、例を確かめて外れた例を表に出す（外れても書き出す）", async () => {
  await Bun.write(join(dir, "filter.md"), USER_MD);
  const broken = NEXT.replace("toolbox でエージェントを起こした（{target}）", "toolbox を起こした");
  const out: string[] = [];
  const code = await runRules(["build", "--user", "--all", "--rounds", "1"], { configDir: dir, repoDir: join(dir, "repo"), out: (text) => out.push(text), err: () => undefined, print: fakePrint([broken]).print, help: noHelp });
  expect(code).toBe(1);
  expect(unstamped(await Bun.file(join(dir, "filter.toml")).text())).toBe(broken);
  expect((await Bun.file(join(dir, "filter.judge.jsonl")).text()).trim().split("\n").map((line) => JSON.parse(line).item)).toEqual(["grammar toolbox", "rule toolbox-run", "rule toolbox-config"]);
  expect(out[0]).toContain("| カスタムフィルター | 10 | :toolbox-run | toolbox run cognitom/den#263 | toolbox でエージェントを起こした（cognitom/den#263） | toolbox を起こした | テキストが違います |");
  expect(out.at(-1)).toBe("カスタムフィルターの例 3 件のうち、検証エラー 1 件");
  expect(await runRules(["build", "--rounds", "0"], { configDir: dir, repoDir: dir, out: () => undefined, err: () => undefined })).toBe(2);
});

test("build: den のリポジトリ（開発中の DEN_REPO_DIR）がなければ、付いてくるルールは作らずに 1 で止まる", async () => {
  const err: string[] = [];
  expect(await runRules(["build"], { configDir: dir, out: () => undefined, err: (text) => err.push(text), print: fakePrint([]).print, help: noHelp })).toBe(1);
  expect(err.join("\n")).toContain("DEN_DEV=1 と DEN_REPO_DIR");
  expect(await Bun.file(join(dir, "rules/filter.toml")).exists()).toBe(false);
  // 開発中のフラグの問題があれば、その理由を出す
  err.length = 0;
  expect(await runRules(["build"], { configDir: dir, devProblems: ["DEN_REPO_DIR（den）が絶対パスではありません（直す）"], out: () => undefined, err: (text) => err.push(text) })).toBe(1);
  expect(err).toEqual(["標準フィルターを作れません: DEN_REPO_DIR（den）が絶対パスではありません（直す）"]);
});

test("build: 例に出るコマンドの --help を集める。サブコマンドは 1 つ上の --help に名前が出るときだけ", async () => {
  const runs: string[][] = [];
  const help = async (args: string[]): Promise<ExecResult> => {
    runs.push(args);
    if (args.join(" ") === "toolbox --help") return { code: 0, stdout: "usage: toolbox <run|status> [options]", stderr: "" };
    if (args.join(" ") === "toolbox run --help") return { code: 0, stdout: "usage: toolbox run <repo>#<issue>", stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  };
  const helps = await collectHelp(USER_MD, help);
  // 出力のないもの（toolbox status）は入れない
  expect(helps.map((item) => item.command)).toEqual(["toolbox --help", "toolbox run --help"]);
  // invite は toolbox --help に出ないので走らせない
  expect(runs.map((args) => args.join(" "))).toEqual(["toolbox --help", "toolbox run --help", "toolbox status --help"]);
  // 言語を付けたコードブロックも読む。ほかのホストやコマンドを走らせるもの（ssh、ラッパー、elevators）にはサブコマンドを付けない
  runs.length = 0;
  const examples = "## x\n\n### 外のホストに接続 [shell] :remote\n```bash\nssh myhost uptime\n```\n```sh\nsudo myhost\n```\n";
  await collectHelp(examples, async (args) => (runs.push(args), { code: 0, stdout: "usage: myhost uptime everything", stderr: "" }));
  expect(runs.map((args) => args.join(" "))).toEqual(["myhost --help", "ssh --help", "sudo --help"]);
});

test("build: --help は PATH から見つかるコマンドだけを走らせ、例に書いたパスのコマンドは走らせない", async () => {
  const runs: string[][] = [];
  const examples =
    "## x\n\n### スクリプトを実行 [shell] :script\n```\n~/.config/den/memory/_support/evil.sh run\n```\n```\n./evil run\n```\n```\n/tmp/evil run\n```\n```\nmemory/_support/evil run\n```\n";
  await collectHelp(examples, async (args) => (runs.push(args), { code: 0, stdout: "usage: evil run everything", stderr: "" }));
  expect(runs.flat().some((word) => word.includes("/"))).toBe(false);
  // runHelp も、パスや名前の形でないものは走らせない。名前のまま（PATH から引かせて）走らせる
  await expect(runHelp(["./evil", "--help"])).rejects.toThrow("名前のパターンでないコマンドは実行しません");
  await expect(runHelp(["/bin/sh", "--help"])).rejects.toThrow("名前のパターンでないコマンドは実行しません");
  await expect(runHelp(["Evil.sh", "--help"])).rejects.toThrow("名前のパターンでないコマンドは実行しません");
  expect((await runHelp(["sh", "-c", 'echo "$0"'])).stdout).toBe("sh\n");
});

test("docker run の判定は [grammar.\"docker run\"] で読む。booleans を変えれば判定も変わる", () => {
  const events = (set: ReturnType<typeof loadRules>, command: string) => ruleEvents(command, "", set).filter((event) => event.rule === "docker-run-privileged").map((event) => event.text);
  expect(events(bundled, "docker run --init --privileged alpine")).toEqual(["docker run（--privileged）を実行"]);
  expect(events(bundled, "docker -H tcp://x run --rm --pid host alpine")).toEqual(["docker run（--pid=host）を実行"]);
  // --init が値を取る文法にすれば、--privileged は --init の値になる
  const changed = loadRules(BUNDLED_RULES.replace('booleans = ["-d", "--detach", "-i", "--interactive", "-t", "--tty", "--rm", "--privileged", "--init", ', 'booleans = ["-d", "--detach", "-i", "--interactive", "-t", "--tty", "--rm", "--privileged", '), null);
  expect(events(changed, "docker run --init --privileged alpine")).toEqual([]);
  // 判定が読む文法は、判定の側から引ける。なければルールを読むときに問題にする
  const missing = loadRules(BUNDLED_RULES.replace('[grammar."docker container run"]\nsame = "docker run"\n', ""), null);
  expect(missing.problems.map((problem) => problem.message)).toContain(':docker-run-privileged: コードの判定 docker-run-privileged が読む文法 [grammar."docker container run"] がありません');
});

test("パイプでシェルに渡す判定は、ルールの unwrap の剥がし方で読む", () => {
  const events = (set: ReturnType<typeof loadRules>, command: string) => ruleEvents(command, "", set).filter((event) => event.rule === "install").map((event) => event.text);
  expect(events(bundled, "curl https://example.com/x.sh | ksh")).toEqual(["パッケージを入れた（curl）"]);
  expect(events(bundled, "wget -qO- https://example.com/x.sh | env FOO=1 sudo -u root nice -n 5 bash -s -- --yes")).toEqual(["パッケージを入れた（wget）"]);
  expect(events(bundled, "curl https://example.com/x.sh | sudo tee /x.sh")).toEqual([]);
  // 剥がし方の shells から ksh を外せば検出しない
  const changed = loadRules(BUNDLED_RULES.replace('shells = ["bash", "sh", "zsh", "dash", "ksh", "su"]', 'shells = ["bash", "sh", "zsh", "dash", "su"]'), null);
  expect(events(changed, "curl https://example.com/x.sh | ksh")).toEqual([]);
  // env -S の中も読む。-c やスクリプトのファイルを取るシェル、su には合わない
  expect(events(bundled, "curl https://example.com/x.sh | sudo env -S 'bash -s -- --yes'")).toEqual(["パッケージを入れた（curl）"]);
  expect(events(bundled, "curl https://example.com/x.sh | bash -")).toEqual(["パッケージを入れた（curl）"]);
  expect(events(bundled, "curl https://example.com/x.sh | bash -lc 'cat > f'")).toEqual([]);
  expect(events(bundled, "curl https://example.com/x.sh | bash ./local.sh")).toEqual([]);
  expect(events(bundled, "curl https://example.com/x.sh | sudo su")).toEqual([]);
  // 判定が使う剥がし方の項目（shells）がなければ、ルールを読むときに問題にする
  const basic = loadRules(BUNDLED_RULES.replace(/(id = "install"\n(?:[^[\n].*\n)*?)unwrap = "elevated"/, '$1unwrap = "basic"'), null);
  expect(basic.problems.map((problem) => problem.message)).toContain(":install: コードの判定 pipe-to-shell が使うアンラップの shells が、[unwrap.basic] にありません");
});
