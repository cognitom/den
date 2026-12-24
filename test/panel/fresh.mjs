// まとめた JS と CSS（dist/console.js・dist/console.css）が、元のファイルより新しいかを確かめる。撮る道具（shots.playwright.mjs の globalSetup・live.mjs）が読み込む前に呼ぶ。
// まとめ直しは、bun run panel:watch（src/web/panel-bundle.ts --watch）が console/ の変化を見てする。撮影は node で動き、bun を呼べないこともあるので、
// 見ている印（dist/console.watch）が新しい間は、まとめている最中か次のまとめ直しが控えている間（busy）と、まとめたものが古い間は待つ。見ていなければ bun でまとめ直してみて、bun がなければ止める。
import { spawnSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";

/** 見ている印がこれより古ければ、見ていないとみなす（印は 1 秒ごとに書き直す）。 */
const WATCH_STALE_MS = 3000;
/** 見ているときに、まとめ直し終わるまで待つ上限。 */
const WAIT_MS = 30_000;

/** ディレクトリ dir の中の、ext のどれかで終わるファイル（`<dir>/<dir からのパス>`）。 */
const filesOf = async (dir, ext) => (await readdir(resolve(dir), { recursive: true })).filter((n) => ext.some((e) => n.endsWith(e))).map((n) => `${dir}/${n}`);
/** 部品の一覧（Ladle）だけが読むファイル（*.stories.tsx と、その枠の story.tsx・story.module.css）。コンソールのまとめには入らない。 */
const storyOnly = (name) => /\.stories\.tsx$|\/story\.(tsx|module\.css)$/.test(name);

/** まとめたものと、その元のファイル。コンソールは console/ と、依存（package.json・bun.lock）を読む。 */
const BUNDLES = [
  { out: "dist/console.js", sources: async () => [...(await filesOf("console", [".ts", ".tsx", ".js"])).filter((n) => !storyOnly(n)), "package.json", "bun.lock"] },
  { out: "dist/console.css", sources: async () => (await filesOf("console", [".css"])).filter((n) => !storyOnly(n)) },
];

/** 古いまとめ（なければ「ない」、古ければ新しい元のファイル）の説明。どれも新しければ空。 */
async function staleness() {
  const found = [];
  for (const { out, sources } of BUNDLES) {
    const built = await stat(resolve(out)).catch(() => null);
    const stale = [];
    for (const name of await sources()) if (!built || (await stat(resolve(name))).mtimeMs > built.mtimeMs) stale.push(name);
    if (!built) found.push(`${out} がない`);
    else if (stale.length) found.push(`${out} が ${stale.join(", ")} より古い`);
  }
  return found;
}

/** bun run panel:watch の印。見ていなければ（印がないか古い）null、見ていれば { busy（まとめている最中か、次のまとめ直しが控えているか）, failed（最後のまとめ直しが失敗したか）}。 */
async function watching() {
  const mark = await readFile(resolve("dist/console.watch"), "utf8").then(JSON.parse).catch(() => null);
  if (!mark || !Number.isFinite(mark.at) || Date.now() - mark.at >= WATCH_STALE_MS) return null;
  return { busy: !!mark.busy, failed: !!mark.failed };
}

/** まとめたものが新しくなるまで待つ。見ていなければ bun でまとめ直す。新しくならなければ、理由を出して止める。 */
export async function assertFresh() {
  let stale = await staleness();
  let watch = await watching();
  // まとめ直しの最中に直したものは、まとめたものの時刻が新しくても中身が古いので、見ているときは busy が外れるまで待つ
  if (watch) {
    const until = Date.now() + WAIT_MS;
    while ((stale.length || watch?.busy) && Date.now() < until) {
      // 失敗したら、待っても新しくならないので、すぐに止める（busy の間は、次のまとめ直しを待つ）
      if (watch?.failed && !watch.busy) break;
      await new Promise((r) => setTimeout(r, 100));
      [stale, watch] = await Promise.all([staleness(), watching()]);
    }
    if (watch?.failed && !watch.busy) {
      console.error("panel:watch のまとめ直しが失敗した（その出力を見てください）");
      process.exit(1);
    }
    if (!stale.length && !watch?.busy) return;
    console.error(`${stale.length ? stale.join("。") : "まとめ直しが終わらない"}。bun run panel:watch がまとめ直せていない（その出力を見てください）`);
    process.exit(1);
  }
  if (!stale.length) return;
  const run = spawnSync("bun", ["src/web/panel-bundle.ts"], { stdio: "inherit" });
  if (run.error?.code === "ENOENT") {
    console.error(`${stale.join("。")}。bun が見つからないので、まとめ直せない。bun run panel:watch を立てておくか、bun run panel でまとめてください`);
    process.exit(1);
  }
  stale = await staleness();
  if (run.status !== 0 || stale.length) {
    console.error(`まとめ直せない${stale.length ? `: ${stale.join("。")}` : ""}`);
    process.exit(1);
  }
}
