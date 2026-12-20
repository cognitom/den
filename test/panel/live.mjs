// 見本の検討で、開いたままのブラウザに CSS を差し替えては 1 枚ずつ撮る。確かめはしない（PR の確かめは shots.mjs）。
// 立てる:  node test/panel/live.mjs                  （止めるまで動く。dist/console.js と dist/console.css が書き換わったら読み直し、次に撮るときにページを読み直す。
//                                                   bun run panel:watch を一緒に立てておけば、console/ を直すたびにまとめ直したものを撮る）
// 撮る:    node test/panel/live.mjs shot '<JSON>'     （同じコンテナの中で打つ）
// JSON: name（画像の名前。.shots/live-<name>.png）、scene（scenes.mjs の場面。既定は normal）、path（既定は /r/<場面の scope>）、
//       w・h（既定は 883×727）、dark、css（足す CSS。前の撮影の分は消える）、eval（撮る前にページで評価する式。変えた状態は次の撮影に残る）、
//       reload（ページを読み直してから撮る。eval の状態を消すとき）。h を省くと w の端末の高さ（444→858、883→727、1440→960）
// 入れる代用品は scenes.mjs の場面と、repos の場面のリポジトリの一覧だけ。ホーム（/）・通知の設定・レポートの代用品は入れない
// かかった時間を返し、.shots/live-times.log に残す。10 秒を超えたら警告を出す。
import { appendFileSync, watch } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { chromium } from "playwright";
import * as scenes from "./scenes.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { SEED, fakeRepos } from "./shots-repos.mjs";
import { stub } from "./stub.mjs";
import { sceneAnswer, serveWeb } from "./web-page.mjs";
import { assertFresh } from "./fresh.mjs";

const PORT = 9311;
const SLOW_MS = 10000;
const OUT = resolve(".shots");

if (process.argv[2] === "shot") {
  const res = await fetch(`http://127.0.0.1:${PORT}/shot`, { method: "POST", body: process.argv[3] ?? "{}" }).catch(() => null);
  if (!res) {
    console.error("live.mjs が立っていない。先に node test/panel/live.mjs を打つ");
    process.exit(1);
  }
  const text = await res.text();
  if (!res.ok) {
    console.error(text);
    process.exit(1);
  }
  const { file, ms } = JSON.parse(text);
  console.log(`${file} ${ms}ms`);
  if (ms > SLOW_MS) console.log(`撮影が ${SLOW_MS / 1000} 秒を超えた。撮るのを止めて手順を見直す`);
  process.exit(0);
}

/** 端末の大きさ（帯を除いた画面の大きさごと）。shots-panel2.mjs の PANEL2_RAIL_SIZES と同じ。ほかの大きさは、画面の大きさを表示の大きさにする */
const DEVICES = {
  "1440x960": { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2 },
  "883x727": { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438, hasTouch: true },
  "444x858": { screen: { width: 444, height: 970 }, deviceScaleFactor: 2.438, hasTouch: true },
};
/** 場面を名前で探す。見本の場面の一覧にも同じ名前（repos など）があるので、scenes.mjs が直に出す場面を先に探す */
const isScene = (name) => (s) => s && typeof s === "object" && !Array.isArray(s) && s.name === name;
const sceneOf = (name) => Object.values(scenes).find(isScene(name)) ?? Object.values(scenes).flat().find(isScene(name));
await assertFresh();
/** 配るコンソールの CSS と JS。まとめ直されたら（bun run panel:watch）読み直し、次に撮るときにページを読み直す。 */
const ASSETS = { css: "", js: "", answer: sceneAnswer(scenes.normalScene.payloads), rev: 0 };
const loadAssets = async () => {
  const [css, js] = await Promise.all([readFile(resolve("dist/console.css"), "utf8"), readFile(resolve("dist/console.js"), "utf8")]);
  if (css === ASSETS.css && js === ASSETS.js) return;
  Object.assign(ASSETS, { css, js, rev: ASSETS.rev + 1 });
};
await loadAssets();
// まとめたものが書き換わったら読み直す（書き終わるまで少し待つ。読めなければ次の変化を待つ）
let reloading = null;
watch(resolve("dist"), (_, name) => {
  if (name !== "console.js" && name !== "console.css") return;
  clearTimeout(reloading);
  reloading = setTimeout(() => loadAssets().catch(() => {}), 100);
});
const SITE = await serveWeb(ASSETS);
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const onDisconnected = () => {
  console.error("ブラウザが落ちた。live.mjs を立て直す");
  process.exit(1);
};
browser.on("disconnected", onDisconnected);
/** 幅・高さ・場面ごとに開いたままのページ。同じアドレスなら読み直さない。 */
const pages = new Map();

function pageFor(w, h, sceneName) {
  const key = `${w}x${h}:${sceneName}`;
  if (!pages.has(key)) pages.set(key, openPage(w, h, sceneName).catch((error) => {
    pages.delete(key);
    throw error;
  }));
  return pages.get(key);
}

async function openPage(w, h, sceneName) {
  const scene = sceneOf(sceneName);
  if (!scene) throw new Error(`場面「${sceneName}」がない`);
  const device = DEVICES[`${w}x${h}`] ?? { screen: { width: w, height: h }, hasTouch: true };
  const context = await browser.newContext({ viewport: { width: w, height: h }, ...device });
  const page = await context.newPage();
  await page.addInitScript(fakeTransport);
  if (scene === scenes.reposScene) await page.addInitScript(fakeRepos, SEED);
  await page.addInitScript(stub, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client });
  return { page, scene, url: null, rev: ASSETS.rev };
}

/** w だけのときの高さ */
const HEIGHT_OF = { 444: 858, 883: 727, 1440: 960 };

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/shot") {
    res.statusCode = 404;
    res.end("POST /shot だけ");
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const started = Date.now();
  try {
    const o = JSON.parse(body || "{}");
    const name = o.name ?? "shot";
    if (!/^[\w-]+$/.test(name)) throw new Error("name は英数字・_・- だけ");
    const w = o.w ?? 883;
    const key = [w, o.h ?? HEIGHT_OF[w] ?? 727, o.scene ?? "normal"];
    const entry = await pageFor(...key);
    if (entry.page.isClosed()) {
      pages.delete(`${key[0]}x${key[1]}:${key[2]}`);
      throw new Error("ページが閉じていた。もう一度撮る");
    }
    const { page, scene } = entry;
    const url = SITE.origin + (o.path ?? `/r/${encodeURIComponent(scene.scope)}`);
    // アドレスが替わったか、まとめ直したコンソールを配るようになったら、読み直す
    if (entry.url !== url || entry.rev !== ASSETS.rev || o.reload) {
      await page.goto(url, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      entry.url = url;
      entry.rev = ASSETS.rev;
    }
    await page.emulateMedia({ colorScheme: o.dark ? "dark" : "light" });
    await page.evaluate((text) => {
      const style = document.getElementById("live-css") ?? document.head.appendChild(Object.assign(document.createElement("style"), { id: "live-css" }));
      style.textContent = text;
    }, o.css ?? "");
    if (o.eval) await page.evaluate(o.eval);
    await page.waitForTimeout(150);
    const file = `${OUT}/live-${name}.png`;
    await page.screenshot({ path: file, animations: "disabled" });
    const ms = Date.now() - started;
    appendFileSync(`${OUT}/live-times.log`, `${new Date().toISOString()} ${name} ${ms}ms\n`);
    res.end(JSON.stringify({ file, ms }));
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error?.message ?? error));
  }
});
server.on("error", async (error) => {
  console.error(error.code === "EADDRINUSE" ? `live.mjs はもう立っている（${PORT}）` : error.message);
  browser.off("disconnected", onDisconnected);
  await browser.close();
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => console.log(`live.mjs: ${PORT} で待っています`));
