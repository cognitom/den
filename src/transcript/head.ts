/**
 * 番号もブランチも渡さない `gh pr merge` がマージする PR の決め方（gh 2.103 の `pkg/cmd/pr/shared` に合わせる）。
 * 作業ディレクトリの git の設定から、PR の番号か、PR を引く head のブランチとそのリポジトリを決める。
 */

/**
 * `git <args>` を作業ディレクトリで呼ぶ。0 で終われば標準出力そのもの、それ以外と `timeout` ミリ秒を過ぎたときは null。
 * 時間切れならプロセスを止め、終わるのを待たずに返す。テストで差し替える。
 */
export type GitRun = (args: string[], timeout: number) => Promise<string | null>;

/**
 * gh が PR を引く先。
 * - `number`: 追跡先が PR の参照（`refs/pull/<n>/head`）なので、その番号の PR。
 * - `branch`: head のブランチ。`repo` は head のリモートのリポジトリ（`owner/repo`）、リモートがなければ null（gh は PR のリポジトリとみなす）。
 */
export type PullHead = { kind: "number"; number: number } | { kind: "branch"; branch: string; repo: string | null };

/**
 * gh と同じ順に決める。決められない（git が失敗した、時間切れ、gh が失敗する設定）なら null。
 * git は今のブランチ・設定（`git config -l -z`）・`@{push}` の 3 回を並べて呼び、どれも `until`（`Date.now()` の時刻）で打ち切る。
 * 1. 今のブランチ（`git branch --show-current`）。なければ null。
 * 2. `branch.<名前>.merge` が `refs/pull/<n>/head` なら番号 n。
 * 3. `@{push}` が `refs/remotes/<リモート>/<ブランチ>` に解ければ、そのリモートとブランチ。リモートは設定にあるリモートの名前で前方一致させる（名前に `/` を含むものもある）。
 * 4. 解けなければ、ブランチは今のブランチ（`push.default` が `upstream`・`tracking` なら `branch.<名前>.merge` のブランチ。なければ決めない）。
 *    リモートは `branch.<名前>.pushRemote`、`remote.pushDefault`、`branch.<名前>.remote` の順。
 */
export async function resolvePullHead(git: GitRun, until: number): Promise<PullHead | null> {
  const left = () => until - Date.now();
  if (left() <= 0) return null;
  const [branchOut, configOut, pushOut] = await Promise.all([
    git(["branch", "--show-current"], left()),
    git(["config", "-l", "-z"], left()),
    git(["rev-parse", "--symbolic-full-name", "@{push}"], left()),
  ]);
  const local = branchOut?.trim();
  if (!local || configOut === null) return null;
  const config = parseConfig(configOut);
  const get = (key: string) => config.get(key)?.at(-1) ?? null;
  const branchKey = (name: string) => `branch.${local}.${name}`;
  const mergeRef = get(branchKey("merge"));
  const pullRef = /^refs\/pull\/(\d+)\/head$/.exec(mergeRef ?? "");
  if (pullRef) return { kind: "number", number: Number(pullRef[1]) };

  const remotes = remoteNames(config);
  const push = pushOut?.trim();
  if (push?.startsWith("refs/remotes/")) {
    const rest = push.slice("refs/remotes/".length);
    // 長い名前を先に見る（team と team/origin があれば team/origin）
    const remote = remotes.filter((name) => rest.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
    return remote ? headOn(config, remote, rest.slice(remote.length + 1)) : null;
  }

  const pushDefault = get("push.default") ?? "simple";
  if (!PUSH_DEFAULTS.has(pushDefault)) return null; // gh は知らない値で失敗する
  let branch = local;
  if (pushDefault === "upstream" || pushDefault === "tracking") {
    const fromMerge = mergeRef?.replace(/^refs\/heads\//, "") ?? "";
    if (!fromMerge) return null; // 追跡先のブランチがないので、押し先を決められない
    branch = fromMerge;
  }
  const remote = get(branchKey("pushremote")) ?? get("remote.pushdefault") ?? get(branchKey("remote"));
  return remote ? headOn(config, remote, branch) : { kind: "branch", branch, repo: null };
}

const PUSH_DEFAULTS = new Set(["nothing", "current", "upstream", "tracking", "simple", "matching"]);

type Config = Map<string, string[]>;

/**
 * `git config -l -z` の出力を読む。項目は NUL で区切られ、鍵と値は改行で分かれる（値のない鍵もある）。
 * 鍵の節と変数の名前は git が小文字にして出し、中の名前（ブランチやリモートの名前）はそのまま出す。同じ鍵の値は出た順に持つ。
 */
export function parseConfig(text: string): Config {
  const config: Config = new Map();
  for (const entry of text.split("\0")) {
    if (!entry) continue;
    const at = entry.indexOf("\n");
    const key = at < 0 ? entry : entry.slice(0, at);
    const value = at < 0 ? "" : entry.slice(at + 1);
    config.set(key, [...(config.get(key) ?? []), value]);
  }
  return config;
}

/** 設定にあるリモートの名前（`remote.<名前>.url` のあるもの）。 */
function remoteNames(config: Config): string[] {
  return [...config.keys()].flatMap((key) => (key.startsWith("remote.") && key.endsWith(".url") && key.length > "remote..url".length ? [key.slice("remote.".length, -".url".length)] : []));
}

/** リモート（名前か URL）のリポジトリで head を作る。GitHub のリポジトリに解けなければ null（gh は失敗する）。 */
function headOn(config: Config, remote: string, branch: string): PullHead | null {
  const url = isRemoteUrl(remote) ? remote : (config.get(`remote.${remote}.url`)?.[0] ?? null);
  const repo = url ? githubRepoOf(rewriteUrl(config, url)) : null;
  return repo ? { kind: "branch", branch, repo } : null;
}

/** `url.<base>.insteadOf` で URL を書き換える（git と同じく、一番長く一致するもの）。 */
function rewriteUrl(config: Config, url: string): string {
  let best: { base: string; prefix: string } | null = null;
  for (const [key, values] of config) {
    if (!key.startsWith("url.") || !key.endsWith(".insteadof")) continue;
    const base = key.slice("url.".length, -".insteadof".length);
    for (const prefix of values) if (prefix && url.startsWith(prefix) && (!best || prefix.length > best.prefix.length)) best = { base, prefix };
  }
  return best ? best.base + url.slice(best.prefix.length) : url;
}

/** gh と同じく、`://` を含むか `user@host:path` の形ならリモートの URL、それ以外は名前とみなす。 */
export function isRemoteUrl(value: string): boolean {
  if (value.includes("://")) return true;
  // `^[^/:]+@[^/:]+:` と同じ。最初の `/`・`:` までに、頭でも終わりでもない `@` があり、その字が `:`
  const end = value.search(/[/:]/);
  if (end < 0 || value[end] !== ":") return false;
  const at = value.indexOf("@", 1);
  return at > 0 && at < end - 1;
}

/** github.com のリモートの URL から `owner/repo`。ほかのホストや読めない形なら null。 */
export function githubRepoOf(url: string): string | null {
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|[^@/:]+@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

/** `git -C <cwd> <args>` を呼ぶ `GitRun`。 */
export function bunGit(cwd: string): GitRun {
  return async (args, timeout) => {
    if (timeout <= 0) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const late = new Promise<null>((resolve) => controller.signal.addEventListener("abort", () => resolve(null)));
    try {
      const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", signal: controller.signal });
      const done = Promise.all([new Response(proc.stdout).text(), proc.exited]).then(([stdout, code]) => (code === 0 ? stdout : null));
      return await Promise.race([done, late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
