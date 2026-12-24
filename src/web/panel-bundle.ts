// コンソール（console/）の JS と CSS を、入口の console/main.tsx から bun build で 1 つずつにまとめる。
// src/web/panel.ts がマクロとして呼び、ビルドのときに結果を埋め込む。`bun src/web/panel-bundle.ts` で dist/console.js と dist/console.css に書き出す（撮影が読む）。
// マクロの中では Bun.build を呼べない（バンドラが待ち合って止まる）ので、bun build の CLI を別のプロセスで走らせる。
import { mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const CONSOLE_ENTRY = resolve(import.meta.dir, "../../console/main.tsx");
const CONSOLE_JS_OUT = resolve(import.meta.dir, "../../dist/console.js");
const CONSOLE_CSS_OUT = resolve(import.meta.dir, "../../dist/console.css");
// --watch が見ている間、WATCH_BEAT_MS ごとに書き直す印。中身は JSON の { at（書いた時刻）, busy（まとめている最中か、次のまとめ直しが控えているか）}
const WATCH_MARK = resolve(import.meta.dir, "../../dist/console.watch");
const WATCH_BEAT_MS = 1000;
// まとめた結果がこれより短ければ、壊れたまとめとして止める。空の JS を埋めると、コンソールが白いまま何も出ない
const MIN_LENGTH = 1000;

/**
 * コンソールの JS と CSS を、入口の console/main.tsx から bun build でまとめる。JSX と CSS Modules は bun build がそのまま扱う。
 * import した CSS（console/tokens.css と CSS Modules）は 1 つの CSS に出るので、出力のディレクトリに書かせてから読む。
 */
export function bundleConsole(): { js: string; css: string } {
  const out = mkdtempSync(resolve(tmpdir(), "den-console-"));
  try {
    const run = Bun.spawnSync(buildArgs(out), { stdout: "ignore", stderr: "pipe", env: BUILD_ENV });
    return readBundle(out, run.success, run.stderr.toString());
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** bundleConsole と同じものを、待たずに（別のプロセスの終わりを await して）まとめる。--watch が使い、まとめる間も見ている印を書き続ける。 */
async function bundleConsoleAsync(): Promise<{ js: string; css: string }> {
  const out = mkdtempSync(resolve(tmpdir(), "den-console-"));
  try {
    // 出力はファイルに書くので stdout は読まない（pipe のまま読まないと、溜まって止まることがある）
    const run = Bun.spawn(buildArgs(out), { stdout: "ignore", stderr: "pipe", env: BUILD_ENV });
    const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
    return readBundle(out, code === 0, stderr);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// React の本番版を選ばせる。--production は縮めることも含むが、はっきり --minify も渡す。
// 親の NODE_ENV（bun test は test にする）を受け継ぐと --production より優先されて開発版が入るので、子の NODE_ENV も production に決める
const buildArgs = (out: string) => [process.execPath, "build", CONSOLE_ENTRY, "--target=browser", "--format=iife", "--production", "--minify", `--outdir=${out}`];
const BUILD_ENV = { ...process.env, NODE_ENV: "production" };

/** bun build の出力のディレクトリから、まとめた JS と CSS を読む。まとめられなかったか、短すぎれば投げる。 */
function readBundle(out: string, success: boolean, stderrText: string): { js: string; css: string } {
  const stderr = stderrText.trim();
  if (!success) throw new Error(`コンソールの JS をまとめられません:\n${stderr}`);
  if (stderr) console.error(`コンソールの JS をまとめたときの出力:\n${stderr}`);
  const js = readFileSync(resolve(out, "main.js"), "utf8");
  const css = readFileSync(resolve(out, "main.css"), "utf8");
  if (js.trim().length < MIN_LENGTH) throw new Error(`コンソールの JS のまとめが短すぎます（${js.trim().length} 文字）`);
  return { js, css };
}

/** まとめて dist/console.js と dist/console.css に書き出す。書きかけを読まれないよう、隣の一時ファイルに書いてから名前を替える（live.mjs は書き換わるたびに読む）。 */
async function writeConsole() {
  const bundled = await bundleConsoleAsync();
  for (const [path, text] of [[CONSOLE_JS_OUT, bundled.js], [CONSOLE_CSS_OUT, bundled.css]] as const) {
    const part = `${path}.${process.pid}.part`;
    await Bun.write(part, text);
    renameSync(part, path);
  }
}

/** 部品の一覧（Ladle）だけが読むファイル。コンソールのまとめには入らないので、変わってもまとめ直さない（test/panel/fresh.mjs と同じ）。 */
const storyOnly = (name: string) => /\.stories\.tsx$|(^|\/)story\.(tsx|module\.css)$/.test(name);

/**
 * --watch: console/ と依存（package.json・bun.lock）の変化を見て、変わるたびにまとめ直す（止めるまで動く）。
 * 撮影（test/panel/shots.mjs・live.mjs）は node で動き、bun を呼べないこともあるので、まとめ直しはこちらが受け持つ。
 * 続けて変わったら、落ち着いてから（WATCH_QUIET_MS）1 回だけまとめる。まとめられなければ出力を出して、次の変化を待つ。
 */
async function watchConsole() {
  const { watch } = await import("node:fs");
  const WATCH_QUIET_MS = 150;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  // 最後のまとめ直しが失敗したか。印に書き、撮影はすぐに止める（次にまとめられたら外す）
  let failed = false;
  // 見ている印。撮影はこの印が新しい間、busy が外れて、まとめたものが新しくなるまで待つ（test/panel/fresh.mjs）。止めたら消す
  // 書きかけを読まれないよう、一時ファイルに書いてから名前を替える
  let beats = 0;
  const beat = async () => {
    const part = `${WATCH_MARK}.${process.pid}.${beats++}.part`;
    await Bun.write(part, JSON.stringify({ at: Date.now(), busy: running || again || timer !== null, failed }));
    renameSync(part, WATCH_MARK);
  };
  const build = async () => {
    timer = null;
    if (running) {
      again = true;
      void beat();
      return;
    }
    running = true;
    void beat();
    const started = Date.now();
    try {
      await writeConsole();
      failed = false;
      console.log(`まとめ直した（${Date.now() - started}ms）`);
    } catch (error) {
      failed = true;
      console.error(error instanceof Error ? error.message : String(error));
    }
    running = false;
    if (again) {
      again = false;
      await build();
    } else void beat();
  };
  const changed = (name: string | null) => {
    if (name && storyOnly(name)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(build, WATCH_QUIET_MS);
    void beat();
  };
  watch(resolve(import.meta.dir, "../../console"), { recursive: true }, (_, name) => changed(name));
  for (const file of ["package.json", "bun.lock"]) watch(resolve(import.meta.dir, "../..", file), () => changed(file));
  await beat();
  setInterval(beat, WATCH_BEAT_MS);
  const stop = () => {
    rmSync(WATCH_MARK, { force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await build();
  console.log("console/ の変化を見ています（止めるまで動く）");
}

if (import.meta.main) {
  if (process.argv.includes("--watch")) await watchConsole();
  else {
    await writeConsole();
    for (const path of [CONSOLE_JS_OUT, CONSOLE_CSS_OUT]) console.log(path);
  }
}
