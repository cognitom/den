// den のマイグレーションが止まったときのページ（src/web/site-page.ts の haltPage。#815）。
// 手元（127.0.0.1）に den の代わりのサーバーを立て、止まっている間はコンソールのページの代わりにこのページを、/health は halted: true を返す。
// 撮るのは、手順が失敗したときと記録が古すぎるときの 2 つを、明暗と 360px・1440px で（halt-<failed|old>-<明暗>-<幅>.png）。
// 1 つの仕事（failed の明るい画面）では、コピーのボタンと、den が起動し直したら（届かなくなった後に届いたら・止まっていない den が答えたら）
// 自動でいつものコンソールに戻ること、アプリに戻って見えたときに開き直すことも確かめる。
import { createServer } from "node:http";
import { haltPage, HALT_POLL_MS } from "../../src/web/site-page.ts";
import { haltRequest, haltUrl } from "../../src/maintenance/migrations.ts";
import { forwardUntil } from "./clock.mjs";

export const HALT_WIDTHS = [360, 1440];

/** 撮る 2 つの止まり方。見本の Mg1〜Mg6 と同じ内容。 */
const haltOf = (halt) => ({ request: haltRequest(halt), url: haltUrl(halt) });
export const HALTS = {
  failed: haltOf({ kind: "failed", id: "0003-subagent-columns", reason: "no such column: agent" }),
  old: haltOf({ kind: "too_old", done: 3, first: 11, last: 20 }),
};

/**
 * den の代わり。control.halted の間は止まったページ、control.down の間はつないだ接続を何も返さずに切る。
 * /health の halted は control.mark（止まり方のマーク。den はプロンプトのハッシュ）。
 */
async function serveHalt({ request, url }) {
  const control = { halted: true, down: false, pages: 0, mark: "m1" };
  const sockets = new Set();
  const server = createServer((req, res) => {
    if (control.down) return req.socket.destroy();
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/health") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(control.halted ? { ok: true, halted: control.mark } : { ok: true }));
    }
    if (path === "/" || path.startsWith("/r/")) {
      control.pages++;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(control.halted ? haltPage({ request, url, mark: control.mark }) : `<!doctype html><html lang="ja"><meta charset="utf-8"><title>den</title><h1 id="board">盤</h1></html>`);
    }
    res.writeHead(404);
    res.end();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    control,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((done) => server.close(done));
    },
  };
}

/** 1 つの止まり方を、明暗の 1 つで、360px と 1440px で撮る。check なら、コピーとコンソールへの戻り方も確かめる。成り立てば true。 */
export async function haltShots({ browser, shot, kind, colorScheme, check }) {
  const { request, url } = HALTS[kind];
  const den = await serveHalt(HALTS[kind]);
  const wrong = [];
  const errors = [];
  try {
    for (const width of HALT_WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, deviceScaleFactor: 2, colorScheme });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: den.origin });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${den.origin}/r/den`, { waitUntil: "load" });
      const seen = await page.evaluate(() => ({
        title: document.querySelector("h1")?.textContent,
        lead: document.querySelector(".lead")?.textContent,
        ask: document.getElementById("ask")?.textContent,
        link: document.querySelector("#ask a")?.getAttribute("href"),
        links: document.querySelectorAll("#ask a").length,
        buttons: [...document.querySelectorAll("button")].map((b) => b.textContent.trim()),
        tables: document.querySelectorAll("table").length,
        stylesheets: document.querySelectorAll("link[rel=stylesheet]").length,
        scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: document.querySelector("main").getBoundingClientRect().width,
        box: document.querySelector(".box").getBoundingClientRect(),
      }));
      if (seen.title !== "den の更新が止まっています") wrong.push(`見出しが違う: ${seen.title}`);
      if (seen.lead !== "この文を Claude Code に渡して、直してもらってください。") wrong.push(`一言が違う: ${seen.lead}`);
      if (seen.ask !== request) wrong.push(`頼み文が違う: ${seen.ask}`);
      if (seen.link !== url || seen.links !== 1) wrong.push(`手順書の URL だけがリンクでない: ${seen.link}（${seen.links} 個）`);
      if (seen.buttons.join(",") !== "コピー") wrong.push(`ボタンがコピーだけでない: ${seen.buttons.join(",")}`);
      if (seen.tables || seen.stylesheets) wrong.push("表か盤の CSS がある");
      if (seen.scroll > 0) wrong.push(`横スクロールがある（${seen.scroll}px）`);
      if (seen.main > 560) wrong.push(`中身の幅が 560px を超える（${seen.main}px）`);
      if (seen.box.right > width - 16 || seen.box.left < 16) wrong.push(`頼み文の欄が左右の余白にかかる: ${JSON.stringify(seen.box)}`);
      await shot(page, `halt-${kind}-${colorScheme}-${width}.png`);

      if (check && width === 360) {
        // コピーのボタンでプロンプトをクリップボードにコピーし、ボタンの字で知らせる
        // click は writeText を待たずに返るので、字が替わるのを待つ
        // 読み直しの間（HALT_POLL_MS）は、ページの時計を進めて待つ。開き直したら（den が数えたページが増えたら）、新しいページを読み終えるまで待つ
        // （古いページのまま後の確かめを通さない）。開き直すはずのとき（reopen）は、実際の時間で長めに待ち、開き直さなければ false を返す。
        // 開き直さないはずのときは、読み直しが届くだけの短い間（1 秒）を見る
        const poll = async ({ reopen = false } = {}) => {
          const was = den.control.pages;
          await page.evaluate(() => (window.oldPage = true));
          await page.clock.fastForward(HALT_POLL_MS + 800);
          const until = Date.now() + (reopen ? 10_000 : 1000);
          while (den.control.pages === was && Date.now() < until) await page.waitForTimeout(50);
          if (den.control.pages === was) return false;
          return page.waitForFunction(() => !window.oldPage && document.readyState === "complete", null, { timeout: 10_000 }).then(() => true, () => false);
        };
        await page.click("#copy");
        await page.waitForFunction(() => document.getElementById("copy").textContent.trim() === "コピーしました", null, { timeout: 5000 }).catch(() => wrong.push("コピーしたことをボタンに出さない"));
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        if (copied !== request) wrong.push(`コピーした文が頼み文でない: ${copied}`);
        // 止まったままなら読み直さない
        const pages = den.control.pages;
        await poll();
        if (den.control.pages !== pages) wrong.push("止まったままの den で読み直す");
        // アプリに戻って見えたときは開き直す
        await Promise.all([page.waitForNavigation(), page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))]);
        if (den.control.pages !== pages + 1) wrong.push("アプリに戻っても開き直さない");
        // den が起動し直した（届かなくなった後に届いた）ら、止まったままでも開き直す
        den.control.down = true;
        await poll();
        den.control.down = false;
        if (!(await poll({ reopen: true })) || den.control.pages < pages + 2) wrong.push("den が起動し直しても開き直さない");
        await page.waitForSelector("h1");
        // 別の止まり方（マークが違う）で答えたら、開き直して今の止まったページにする
        const before = den.control.pages;
        den.control.mark = "m2";
        if (!(await forwardUntil(page, () => document.querySelector("main")?.dataset.halt === "m2", { step: HALT_POLL_MS, max: 3 }))) wrong.push("別の止まり方の den が答えても、開き直さない");
        if (den.control.pages <= before) wrong.push("別の止まり方で開き直さない");
        // 止まっていない den が答えたら、いつものコンソール（ここでは代わりの #board のページ）に切り替わる
        den.control.halted = false;
        if (!(await forwardUntil(page, "#board", { step: HALT_POLL_MS, max: 3 }))) wrong.push("止まっていない den が答えても、いつものコンソールの代わりのページに切り替わらない");
        den.control.halted = true;
      }
      await context.close();
    }
  } finally {
    await den.close();
  }
  const ok = wrong.length === 0 && errors.length === 0;
  console.log(`${ok ? "ok  " : "FAIL"} halt-${kind}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return ok;
}
