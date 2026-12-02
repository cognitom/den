// コンソールの JS を、入口の panel/panel.js から bun build で 1 つにまとめる。panel/ の中の import はすべて 1 つのファイルに入れる。
// src/panel.ts がマクロとして呼び、ビルドのときに結果を埋め込む。`bun src/panel-bundle.ts` で dist/panel.js に書き出す（just shots が読む）。
// マクロの中では Bun.build を呼べない（バンドラが待ち合って止まる）ので、bun build の CLI を別のプロセスで走らせる。
import { resolve } from "node:path";

const PANEL_ENTRY = resolve(import.meta.dir, "../panel/panel.js");
const PANEL_OUT = resolve(import.meta.dir, "../dist/panel.js");
// まとめた結果がこれより短ければ、壊れたまとめとして止める。空の JS を埋めると、コンソールが白いまま何も出ない
const MIN_LENGTH = 1000;

export function bundlePanel(): string {
  // lit-html は package.json の exports で開発版（development）と本番版を分けている。bun build は既定で開発版を選ぶので、
  // --production で本番版を選ばせる。--production は縮めることも含むが、はっきり --minify も渡す。
  // 親の NODE_ENV（bun test は test にする）を受け継ぐと --production より優先されて開発版が入るので、子の NODE_ENV も production に決める
  const run = Bun.spawnSync([process.execPath, "build", PANEL_ENTRY, "--target=browser", "--format=iife", "--production", "--minify"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NODE_ENV: "production" },
  });
  const stderr = run.stderr.toString().trim();
  if (!run.success) throw new Error(`コンソールの JS をまとめられません:\n${stderr}`);
  if (stderr) console.error(`コンソールの JS をまとめたときの出力:\n${stderr}`);
  const js = run.stdout.toString();
  if (js.trim().length < MIN_LENGTH) throw new Error(`コンソールの JS のまとめが短すぎます（${js.trim().length} 文字）`);
  return js;
}

if (import.meta.main) {
  await Bun.write(PANEL_OUT, bundlePanel());
  console.log(PANEL_OUT);
}
