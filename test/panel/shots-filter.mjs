// フィルターの画面の撮影（shots-panel2-filter.mjs）と見本の書き出し（shots-mock.mjs）が使う、フィルターのツールの代用品（fakeFilters）と場面のデータ。
// den のコンソールのツール（get_custom_filter・save_custom_filter・list_filters・set_filter_off・list_log_filter・set_log_filter）は、
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。
// データは、見本（デザインキャンバスの「コマンドフィルターの画面」）と同じカスタムフィルター（CUSTOM）・標準フィルターの一覧（ENTRIES）・ログフィルターの一覧（LOG_TOOLS）。

/**
 * ブラウザの中で動く、コマンドフィルターのツールの代用品。fake-den.mjs の __installDen を包み、コマンドフィルターのツールだけをここで答える（ほかは場面の代用品へ）。
 * カスタムフィルターは window.__lf（get_custom_filter の形）、標準フィルターは window.__sf（list_filters の形）。呼んだものは window.__lfCalls に残す。
 * 保存すると作り直している間（building）にし、window.__lf.build を書き換えるまでそのままにする。
 */
export function fakeFilters() {
  const TOOLS = ["get_custom_filter", "save_custom_filter", "list_filters", "set_filter_off", "list_log_filter", "set_log_filter"];
  window.__lfCalls = [];
  async function answer(tool, input) {
    // ログフィルター（window.__lg。list_log_filter の形）
    if (tool === "list_log_filter") {
      // window.__lgSlow（ミリ秒）があれば、読み込みを遅らせる
      if (window.__lgSlow) await new Promise((resolve) => setTimeout(resolve, window.__lgSlow));
      return structuredClone(window.__lg);
    }
    if (tool === "set_log_filter") {
      if (window.__lgFail) throw structuredClone(window.__lgFail);
      const choice = input.choice === "default" ? null : input.choice;
      window.__lg.tools = window.__lg.tools.map((r) => (r.name === input.name ? { ...r, choice, shown: (choice ?? r.default) === "on" } : r));
      return { name: input.name, choice };
    }
    if (tool === "get_custom_filter") {
      // window.__lfSlow（ミリ秒）があれば、読み込みを遅らせる
      if (window.__lfSlow) await new Promise((resolve) => setTimeout(resolve, window.__lfSlow));
      // window.__lfFail があれば、その失敗で断る
      if (window.__lfFail) throw structuredClone(window.__lfFail);
      return structuredClone(window.__lf);
    }
    if (tool === "save_custom_filter") {
      // window.__lfSaveHold を立てている間はレスポンスを止め、window.__lfSaveRelease() で返す。window.__lfSaveFail があれば、その失敗で断る
      if (window.__lfSaveHold) await new Promise((resolve) => { window.__lfSaveRelease = () => { window.__lfSaveHold = false; resolve(); }; });
      if (window.__lfSaveFail) throw structuredClone(window.__lfSaveFail);
      window.__lf = { ...window.__lf, text: input.text, build: { state: "building", started_at: Date.now() - 2 * 60_000, finished_at: null, failures: [], error: null } };
      return structuredClone(window.__lf);
    }
    if (tool === "list_filters") return structuredClone(window.__sf);
    // set_filter_off。window.__sfHold を立てている間はレスポンスを止め、window.__sfRelease() で返す
    if (window.__sfHold) await new Promise((resolve) => { window.__sfRelease = () => { window.__sfHold = false; resolve(); }; });
    // window.__sfFail があれば、その失敗で断る
    if (window.__sfFail) throw structuredClone(window.__sfFail);
    const off = window.__sf.off.filter((id) => id !== input.id);
    if (input.off) off.push(input.id);
    window.__sf.off = off;
    return { id: input.id, off: input.off, off_ids: [...off] };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__lfCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

/** 見本（Lf2）のカスタムフィルター。21 行目は Lf7 で外れる行。 */
export const CUSTOM = `# den の利用者の決まり

polar の決まり。書き方は den の \`rules/filter.md\` と同じ。決まりの id は、付いてくる決まりと重ならない名前にする。

例の中の人格のリポジトリは cognitom/den。

## polar

### polar でエージェントを起こした（#263） [claude, important] :polar-run
\`\`\`
polar run 263
\`\`\`

### polar でエージェントを起こした（polar#12） [claude, important] :polar-run
\`\`\`
polar run 12 --repo cognitom/polar
\`\`\`

### polar でエージェントを起こした [claude, important] :polar-run
\`\`\`
polar run
\`\`\`

\`\`\`
polar run --all
\`\`\`

### polar で issue なしのエージェントを起こした [claude, important] :polar-run-new
\`\`\`
polar run --new
\`\`\`

\`\`\`
polar run --new --repo cognitom/polar --model sonnet
\`\`\`

#### ~ 何が起きるかを見るだけ
\`\`\`
polar run --dry
\`\`\`

### polar のエージェントを起こし直した [claude] :polar-knock
\`\`\`
polar knock 3f2a91b4c8d7
\`\`\`

### polar の環境を破棄した [docker, danger] :polar-rm
\`\`\`
polar rm 3f2a91b4c8d7
\`\`\`

### polar の環境を用意し直した [docker] :polar-provision
\`\`\`
polar provision 3f2a91b4c8d7
\`\`\`
`;
export const IDLE = { state: "idle", started_at: null, finished_at: null, failures: [], error: null };

/** 標準フィルターの一覧（list_filters の entries の形）。見本の Sf1〜3 に出る分だけを、den の rules/filter.md からコピーしたもの。 */
const c = (command, output = null) => ({ command, output });
const e = (section, id, ext, heading, commands, negatives = []) => ({ id, extends: ext, heading, section, commands, negatives });
export const ENTRIES = [
  e("GitHub", "issue-create", null, "issue #263 を作成", [c("gh issue create --title 'git push を直す' --body-file body.md", "https://github.com/cognitom/den/issues/263")],
    [{ reason: "読むだけ", commands: [{ command: "gh issue view 263" }] }, { reason: "結果に URL がない（作成できなかった）", commands: [{ command: "gh issue create --title x --body y" }] }]),
  e("GitHub", "create-assign", "issue-create", "issue #264 を作成（cognitom-bot にアサイン）", [c("gh issue create -t x -F a.md --assignee cognitom-bot", "https://github.com/cognitom/den/issues/264")]),
  e("GitHub", "issue-create", null, "issue polar#12 を作成", [c("gh issue create -R cognitom/polar -t x -b y", "https://github.com/cognitom/polar/issues/12")]),
  e("GitHub", "issue-create", null, "issue someone/lib#3 を作成", [c("gh issue create -R someone/lib -t x -b y", "https://github.com/someone/lib/issues/3")]),
  e("GitHub", "issue-create", null, "issue を作成", [c("gh issue create -F a.md >/dev/null"), c("A=$(gh issue create -R cognitom/den --title x --body y | grep -o '[0-9]*$') && echo A=$A", "A=372")],
    [{ reason: "ヘルプを表示するだけ", commands: [{ command: "gh issue create --help | grep -i title" }] }, { reason: "ブラウザで開くだけ", commands: [{ command: "gh issue create --web -t x | cat" }] }]),
  e("GitHub", "pr-create", null, "PR #270 を作成", [c("gh pr create --fill", "https://github.com/cognitom/den/pull/270")]),
  e("GitHub", "create-assign", "pr-create", "PR #272 を作成（cognitom にアサイン）", [c("gh pr create --fill --assignee cognitom", "https://github.com/cognitom/den/pull/272")]),
  e("GitHub", "pr-create", null, "PR polar#9 を作成", [c("gh pr create -R cognitom/polar --fill", "https://github.com/cognitom/polar/pull/9")]),
  e("GitHub", "pr-create", null, "PR を作成", [c("gh pr create --fill >/dev/null")]),
  ...["PR #270 をマージ", "PR #271 をマージ", "PR polar#8 をマージ", "PR polar#9 をマージ", "PR someone/lib#5 をマージ", "polar の PR をマージ", "PR をマージ"].map((h, i) => e("GitHub", "pr-merge", null, h, [c(`gh pr merge ${270 + i} --squash`)])),
  ...["PR #282 の draft を解除した", "PR polar#9 の draft を解除した", "PR の draft を解除した"].map((h) => e("GitHub", "pr-ready", null, h, [c("gh pr ready 282")])),
  ...["PR #282 を draft に戻した", "PR を draft に戻した"].map((h) => e("GitHub", "pr-draft", null, h, [c("gh pr ready 282 --undo")])),
  e("GitHub", "push", null, "polar/263 に push", [c("git push origin polar/263")]),
  e("GitHub", "push-force", "push", "polar/263 に強制 push", [c("git push -f origin polar/263")]),
  e("GitHub", "push", null, "polar の main に push", [c("git push origin main")]),
  e("GitHub", "push-force", "push", "polar の main に強制 push", [c("git push --force origin main")]),
  e("GitHub", "push", null, "someone/lib の main に push", [c("git push https://github.com/someone/lib main")]),
  e("GitHub", "push", null, "polar に push", [c("git push --all")]),
  e("GitHub", "push", null, "push", [c("git push")]),
  e("GitHub", "push-force", "push", "強制 push", [c("git push -f")]),
  ...["sudo を実行", "su を実行 / sudo を実行", "nsenter を実行", "doas を実行", "pkexec を実行", "sudoedit を実行", "run0 を実行"].map((h) => e("権限昇格", "elevate", null, h, [c("sudo ls")])),
  e("権限昇格", "docker", null, "docker ps を実行", [c("docker ps -a")]),
  ...["docker を実行", "docker build を実行", "docker scout を実行", "docker compose を実行", "docker container を実行", "docker image を実行", "sudo を実行 / docker ps を実行"].map((h) => e("権限昇格", "docker", null, h, [c("docker info")])),
  e("権限昇格", "docker", null, "docker compose を実行", [c("docker compose ps")]),
  e("権限昇格", "docker-exec", "docker", "docker exec を実行", [c("docker exec -it den-bun-1 sh")]),
  e("権限昇格", "docker-exec", "docker", "sudo を実行 / docker exec を実行", [c("sudo docker exec den-bun-1 ls")]),
  e("権限昇格", "docker-exec", "docker", "run0 を実行 / docker exec を実行", [c("run0 docker exec den-bun-1 ls")]),
  e("権限昇格", "docker", null, "docker run を実行", [c("docker run --rm alpine true")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（--privileged、--pid=host、/ をマウント）を実行", [c("docker run --rm -it --privileged --pid=host -v /:/host alpine chroot /host")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（/ をマウント）を実行", [c("docker run --rm -v /:/host alpine ls /host")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（--privileged）を実行", [c("docker run --rm --privileged alpine true")]),
  e("権限昇格", "docker-remove", "docker", "docker のデータを消した", [c("docker system prune -af")]),
  e("ホストと外の操作", "publish", null, "公開（publish）", [c("docker push ghcr.io/cognitom/den:1.0")]),
  e("ホストと外の操作", "publish", null, "公開（publish）", [c("npm publish")]),
  // 親（:push）が別の節にあるオーバーライド。親の行の下に出す
  e("ホストと外の操作", "push-tag", "push", "タグを push", [c("git push --tags")]),
];

/** ログフィルターの一覧（list_log_filter の tools の形）。見本（Lg1〜Lg7）に出る分。見つけた順（名前の順でない）に並べる。 */
const lt = (name, kind, server, def, choice, example, toggleable = true) => ({ name, kind, server, default: def, choice, shown: (choice ?? def) === "on", example, toggleable });
export const LOG_TOOLS = [
  lt("Bash", "tool", null, "on", null, "PR #85 を作成", false),
  lt("SendMessage", "tool", null, "on", null, "den/バグ に送った", false),
  lt("Write", "tool", null, "on", null, "docs/spec/core.md に書き込んだ"),
  lt("Read", "tool", null, "off", "on", "Read"),
  lt("Edit", "tool", null, "on", null, "panel/home.js を編集した"),
  lt("Grep", "tool", null, "off", null, "Grep"),
  lt("Glob", "tool", null, "off", null, "Glob"),
  lt("Agent", "tool", null, "on", null, "サブエージェントに「撮影の場面を探す」を頼んだ"),
  lt("AskUserQuestion", "tool", null, "on", null, "「Bash の行をどの形にしますか」と聞いた"),
  lt("Monitor", "tool", null, "on", null, "「CI の結果」を見張った"),
  lt("SendUserFile", "tool", null, "on", null, "Lg1.png を送った"),
  lt("WebFetch", "tool", null, "on", null, "docs.github.com を開いた"),
  lt("WebSearch", "tool", null, "on", null, "「redis cache ttl」を検索"),
  lt("mcp__plugin_engineering_linear__list_issues", "mcp", "plugin_engineering_linear", "off", null, "plugin_engineering_linear の list_issues"),
  lt("mcp__plugin_engineering_linear__create_issue", "mcp", "plugin_engineering_linear", "on", null, "plugin_engineering_linear の create_issue"),
  lt("mcp__claude-artifacts__Artifact", "mcp", "claude-artifacts", "on", null, "アーティファクト デザインキャンバス を出した"),
  lt("simplify", "skill", null, "on", "off", "simplify を使った"),
  lt("engineering:debug", "skill", null, "on", null, "engineering:debug を使った"),
  lt("code-review", "skill", null, "on", null, "code-review を使った"),
];
