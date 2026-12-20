// コンソールの画面を撮って確かめる（test/panel/shots.playwright.mjs を @playwright/test で走らせる。設定は playwright.config.mjs）。
// 引数に場面の名前（テストの名前の先頭。前方一致で、カンマ区切りか空白区切りで複数）を渡すと、その場面だけを撮る（例: rail,members、home-main、filter-444）。
// --list は、撮らずに場面の名前の一覧を出して終える（名前を添えれば、それに合う名前だけ）。
// --mocks は、書き出しの場面（mock-）だけを撮り、docs/spec/mocks/ に静的な HTML のモックアップと一覧のページを書き出して、撮った画像と比べる（shots-mock.mjs）。
// 書き出しの場面は、--mocks か、名前で mock を選んだときだけ撮る（引数なしでは撮らない）。
// --jobs <数>（-j <数>）は同時に撮る数（既定は CPU の数）。ほかの - で始まる引数（-u など）は、そのまま playwright test に渡す。
// 値を取る playwright test のオプション（--repeat-each 2・-g <式> など。VALUED）は、続く値も場面の名前と読まずに渡す。-u・--update-snapshots は、続くモード（changed・missing・all・none）があれば一緒に渡す。-- から後は、どれもそのまま渡す。
// 撮り終えたら、かかった時間を出す。
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { shotJobs } from "./jobs.mjs";

/** 値を別の引数で取る playwright test のオプション。 */
const VALUED = new Set(["--repeat-each", "--retries", "--reporter", "--timeout", "--global-timeout", "--max-failures", "--shard", "--output", "--trace", "--project", "-g", "--grep", "--grep-invert", "--config", "-c", "--workers"]);
/** -u・--update-snapshots が取れるモード（値は省ける）。 */
const UPDATE_MODES = new Set(["changed", "missing", "all", "none"]);
const args = process.argv.slice(2);
const names = [];
const pass = [];
let list = false;
let mocks = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const m = /^(?:--jobs|-j)(?:=(.*))?$/.exec(arg);
  if (arg === "--") {
    pass.push(...args.slice(i + 1));
    break;
  }
  if (arg === "--list") list = true;
  else if (arg === "--mocks") mocks = true;
  else if (m) {
    const value = m[1] ?? args[++i];
    if (!/^[1-9]\d*$/.test(value ?? "")) {
      console.error(`同時に撮る数が読めない: ${value}（1 以上の整数）`);
      process.exit(2);
    }
    pass.push(`--workers=${value}`);
  } else if (VALUED.has(arg)) {
    if (i + 1 >= args.length) {
      console.error(`${arg} の値がない`);
      process.exit(2);
    }
    pass.push(arg, args[++i]);
  } else if ((arg === "-u" || arg === "--update-snapshots") && UPDATE_MODES.has(args[i + 1])) pass.push(arg, args[++i]);
  else if (arg.startsWith("-")) pass.push(arg);
  else names.push(...arg.split(",").map((s) => s.trim()).filter(Boolean));
}
if (mocks && !names.length) names.push("mock-");
const withMocks = mocks || names.some((n) => n.startsWith("mock"));
const jobs = shotJobs({ mocks: withMocks });
const picked = (title) => !names.length || names.some((n) => title.startsWith(n));

if (list) {
  for (const name of new Set(jobs.filter((j) => picked(j.title)).map((j) => j.name))) console.log(name);
  process.exit(0);
}
const missed = names.filter((n) => !jobs.some((j) => j.title.startsWith(n)));
if (missed.length) {
  console.error(`撮る場面が見つからない: ${missed.join(", ")}（場面の名前: ${[...new Set(jobs.map((j) => j.name))].join(", ")}）`);
  process.exit(2);
}

// テストの名前の先頭に合わせる（--grep はファイルの名前とテストの名前を空白でつないだものに合わせる）。テストの名前に空白はないので、
// 最後の空白の後から終わりまでをテストの名前とし、ファイルの名前には合わせない
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const grep = names.length ? [`--grep=(?:^| )(?:${names.map(escape).join("|")})[^ ]*$`] : [];
const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const started = Date.now();
const run = spawnSync(process.execPath, [cli, "test", ...grep, ...pass], {
  stdio: "inherit",
  env: { ...process.env, ...(withMocks ? { DEN_MOCKS: mocks ? "write" : "1" } : {}) },
});
const sec = Math.round((Date.now() - started) / 1000);
console.log(`画像: .shots/（${Math.floor(sec / 60)} 分 ${sec % 60} 秒）`);
process.exit(run.status ?? 1);
