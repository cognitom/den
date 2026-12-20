// 書き出した部品の一覧（dist/ladle/。bun run parts:build）を配る、手元の HTTP サーバー。parts.mjs が使う。
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";

const ROOT = resolve("dist/ladle");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

/** 書き出しがなければ、または部品より古ければ止める（古い一覧を撮らない）。部品の一覧（名前と Ladle の id）を返す。名前は button-buttons のようにファイルと書き出した名前から作る。 */
export async function ladleStories() {
  const meta = await readFile(resolve(ROOT, "meta.json"), "utf8").then(JSON.parse, () => {
    console.error("dist/ladle/ がない。先に bun run parts:build で書き出す");
    process.exit(1);
  });
  const built = (await stat(resolve(ROOT, "meta.json"))).mtimeMs;
  // 部品と一覧の枠のほか、依存の版（package.json・bun.lock）が変わっても書き出し直す
  for (const name of ["console", ".ladle", "package.json", "bun.lock"]) {
    const files = (await stat(name)).isDirectory() ? (await readdir(name, { recursive: true })).map((n) => `${name}/${n}`) : [name];
    for (const file of files) {
      if ((await stat(file)).mtimeMs > built) {
        console.error(`dist/ladle/ が ${file} より古い。bun run parts:build で書き出し直す`);
        process.exit(1);
      }
    }
  }
  return Object.entries(meta.stories).map(([id, s]) => ({
    id,
    name: `${s.levels.join("-")}-${s.namedExport}`.replace(/([a-z])([A-Z])/g, "$1-$2").replace(/\s+/g, "-").toLowerCase(),
  }));
}

/** dist/ladle/ を配り始める。urlOf(id, theme) は部品だけを出すページ（mode=preview）の URL。extra は、ほかに配るページ（パスと HTML）。 */
export async function serveLadle(extra = {}) {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (extra[path] !== undefined) {
      res.writeHead(200, { "content-type": "text/html" }).end(extra[path]);
      return;
    }
    const file = resolve(ROOT, `.${path.endsWith("/") ? `${path}index.html` : path}`);
    const ok = file.startsWith(ROOT) && (await stat(file).catch(() => null))?.isFile();
    if (!ok) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    urlOf: (id, theme) => `${origin}/?story=${encodeURIComponent(id)}&mode=preview&theme=${theme}`,
    close: () => server.close(),
  };
}
