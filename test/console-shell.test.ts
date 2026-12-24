/// <reference types="bun" />
// 新しいコンソール（console/）の外枠の決め方。幅の境目、アドレス、バージョンの確かめと読み直し、リポジトリの一覧の並び、つながらないときの帯を出す回数、画面を移るキー。
import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { type View, placeOf, repoOf, urlOf } from "../console/address.ts";
import { type Key, type KeysProps, railKey } from "../console/keys.ts";
import { questionsRev, repoRows, rowsOf } from "../console/data.ts";
import type { Persona } from "../console/den.ts";
import { LARGE_SCREEN, breakpoints, layoutOf } from "../console/layout.ts";
import type { Port } from "../console/port.ts";
import { createReload } from "../console/reload.ts";
import { DOWN_AFTER, follow } from "../console/stream.ts";
import { LARGE_SCREEN as SITE_LARGE_SCREEN } from "../src/web/site-page.ts";

/** console/tokens.css の :root の px の値。 */
async function tokens(): Promise<Record<string, number>> {
  const css = await Bun.file("console/tokens.css").text();
  return Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(\d+(?:\.\d+)?)px/g)].map((m) => [m[1]!, Number(m[2])]));
}

test("幅の境目は tokens.css の値から決める", async () => {
  const t = await tokens();
  const points = breakpoints({ two: t["--two-w"]!, gutter: t["--gutter"]!, drawer: t["--drawer-w"]!, slim: t["--rail-slim-w"]!, phone: t["--phone-w"]!, railBody: t["--rail-body-w"]! });
  expect(points).toEqual([800, 840, 1140, 1176, 1516]);
  const at = (w: number) => layoutOf(points.map((p) => w >= p));
  // 444（Fold を閉じた）は 1 列でレールも重ねる。852・883（Fold を開いた）はレールだけを並べる。1440 は一覧も並べられる
  expect(at(444)).toEqual({ wide: false, docked: false, dockable: false, cols: 1 });
  expect(at(852)).toEqual({ wide: true, docked: true, dockable: false, cols: 2 });
  expect(at(883)).toEqual({ wide: true, docked: true, dockable: false, cols: 2 });
  expect(at(1440)).toEqual({ wide: true, docked: true, dockable: true, cols: 2 });
  // 3 列は、レールを並べていれば一覧の分を足した幅から
  expect(at(1516).cols).toBe(3);
  expect(layoutOf([true, false, false, true, false]).cols).toBe(3);
  expect(LARGE_SCREEN).toBe(SITE_LARGE_SCREEN);
});

test("アドレスは / がホーム、/r/<短縮名> がリポジトリで、表示は ?view= に載せる。view がなければ最後に見た軸", () => {
  expect(repoOf("/")).toBe(null);
  expect(repoOf(`/r/${encodeURIComponent("レシピ")}`)).toBe("レシピ");
  expect(repoOf("/r/%E0%A4%A")).toBe(null);
  expect(placeOf("/", "", "members")).toEqual({ repo: null, view: "home" });
  expect(placeOf("/", "?view=inbox", "issues")).toEqual({ repo: null, view: "inbox" });
  expect(placeOf("/r/den", "", "members")).toEqual({ repo: "den", view: "members" });
  expect(placeOf("/r/den", "?view=nope", "issues")).toEqual({ repo: "den", view: "issues" });
  expect(urlOf(null, "home")).toBe("/");
  expect(urlOf(null, "report")).toBe("/?view=report");
  expect(urlOf("den", "home")).toBe("/r/den?view=home");
  expect(urlOf("a b", "issues")).toBe("/r/a%20b?view=issues");
});

test("den のコンソールのバージョンが違えば、そのバージョンのために 1 回だけ読み直す。打っている間は待つ。比べられなければ読み直さない", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  let reloads = 0;
  let typing = false;
  let tick: (() => void) | null = null;
  const env = {
    reload: () => void reloads++,
    storage: () => storage,
    typing: () => typing,
    setInterval: (fn: () => void) => ((tick = fn), 1),
    clearInterval: () => { tick = null; },
  };
  const r = createReload(env);
  r.checkBuild({ console: "a" }, { console: "a" });
  r.checkBuild({ console: "b" }, null);
  r.checkBuild({ panel: "b" }, { console: "a" });
  expect(reloads).toBe(0);
  r.checkBuild({ console: "b" }, { console: "a" });
  expect(reloads).toBe(1);
  // 同じバージョンのためには、読み直した後のページ（作り直したもの）でも読み直さない
  createReload(env).checkBuild({ console: "b" }, { console: "a" });
  expect(reloads).toBe(1);
  // 打っている間は、打ち終えるまで待つ
  typing = true;
  createReload(env).checkBuild({ console: "c" }, { console: "a" });
  expect(reloads).toBe(1);
  tick!();
  expect(reloads).toBe(1);
  typing = false;
  tick!();
  expect(reloads).toBe(2);
  // sessionStorage を使えなければ読み直さない
  createReload({ ...env, storage: () => null }).checkBuild({ console: "d" }, { console: "a" });
  // どちらかのバージョンを読めなければ比べない
  createReload(env).checkBuild({ console: "e" }, null);
  expect(reloads).toBe(2);
});

const person = (id: string, repo: string, state: string, extra: Partial<Persona> = {}): Persona => ({ id, repo, display_name: repo, emoji: "🦊", role: id.includes("--") ? id.split("--")[1]! : null, state, ...extra });

test("リポジトリの一覧は、動いている人格のいるものを先に、エラーの多い順、最近動いた順、名前の順。サポートは入れない", () => {
  const rows = repoRows([
    person("zz", "zz", "offline"),
    person("aa", "aa", "offline"),
    person("web", "web", "online", { last_active: 5 }),
    person("api", "api", "online", { last_active: 9 }),
    person("den", "den", "online", { last_active: 1 }),
    person("den--b", "den", "error"),
    person("_support", "_support", "online"),
  ]);
  expect(rows.map((r) => r.repo)).toEqual(["den", "api", "web", "aa", "zz"]);
  expect(rows[0]!.main.id).toBe("den");
  // 行の丸は、メインを先に、担当はオフラインでないものの後にオフラインのもの
  expect(rowsOf([person("den--x", "den", "offline"), person("den--y", "den", "online"), person("den", "den", "online")]).map((p) => p.id)).toEqual(["den", "den--y", "den--x"]);
});

test("通知の数を読み直す鍵は、質問のリビジョンを名前の順につないだもの。質問を持たない den では null", () => {
  expect(questionsRev({ daemon: { questions_rev: { web: 2, den: 1 } }, personas: [] })).toBe("|den:1,web:2");
  // den を起動し直したら 0 から数え直すので、起動した時刻が違えば別の鍵にする
  expect(questionsRev({ daemon: { started_at: 5, questions_rev: { den: 0 } }, personas: [] })).toBe("5|den:0");
  expect(questionsRev({ daemon: {}, personas: [] })).toBe(null);
  expect(questionsRev(undefined)).toBe(null);
});

test("続けてつなげなかった回数を渡し、つながったら 0 に戻す（DOWN_AFTER 回から帯を出す）", async () => {
  const client = new QueryClient();
  const stop = new AbortController();
  const seen: [string, number][] = [];
  let round = 0;
  const port: Port = {
    call: async () => {
      throw { code: "tool_error", message: "呼ばない" };
    },
    logout: async () => {},
    async stream(_query, { onEvent }) {
      round++;
      if (round === 4) {
        onEvent?.("hello", { heartbeat: 1000 });
        stop.abort();
        return;
      }
      throw { code: "server_unavailable", message: "den に届きません" };
    },
  };
  const realTimeout = globalThis.setTimeout;
  // つなぎ直しの待ちを縮める
  globalThis.setTimeout = ((fn: () => void) => realTimeout(fn, 1)) as typeof setTimeout;
  try {
    await follow(port, client, null, (link, misses) => seen.push([link, misses]), stop.signal);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  expect(DOWN_AFTER).toBe(3);
  expect(seen).toEqual([["offline", 1], ["connecting", 1], ["offline", 2], ["connecting", 2], ["offline", 3], ["connecting", 3], ["open", 0]]);
});

for (const code of ["needs_reauth", "tool_error", "upstream_error"] as const) {
  test(`つなぎ直しても通らない失敗（${code}）では、すぐ DOWN_AFTER 回つなげなかった扱いにして、つなぎ直さない`, async () => {
    const seen: [string, number][] = [];
    let rounds = 0;
    const port: Port = {
      call: async () => {
        throw { code: "tool_error", message: "呼ばない" };
      },
      logout: async () => {},
      async stream() {
        rounds++;
        throw { code, message: "断った" };
      },
    };
    await follow(port, new QueryClient(), null, (link, misses) => seen.push([link, misses]), new AbortController().signal);
    expect(rounds).toBe(1);
    expect(seen).toEqual([["offline", DOWN_AFTER]]);
  });
}

test("Alt+H・N・R・I・M でその画面へ、軸では Alt+↑↓ で一覧の隣のリポジトリへ移る。端・ホーム・設定の画面・「外から」・ほかの修飾キーでは移らない（今のコンソールの railKey と同じ）", () => {
  const key = (k: Partial<Key>): Key => ({ key: "", code: "", altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, repeat: false, ...k });
  const repos = [{ repo: "a" }, { repo: "b" }, { repo: "c" }];
  const at = (repo: string | null, view: View, more: Partial<KeysProps> = {}): KeysProps => ({ place: { repo, view }, axisRepo: repo ?? "a", repos, settings: false, ext: false, closeExt: null, ...more });
  const down = key({ key: "ArrowDown", code: "ArrowDown" }), up = key({ key: "ArrowUp", code: "ArrowUp" });
  // 軸はレールの軸のリポジトリ、ほかは今のリポジトリのままで開く
  expect(railKey(key({ code: "KeyM", key: "µ" }), at("b", "issues"))).toEqual({ repo: "b", view: "members" });
  expect(railKey(key({ code: "KeyH" }), at("b", "members"))).toEqual({ repo: "b", view: "home" });
  expect(railKey(key({ code: "KeyN" }), at("b", "issues"))).toEqual({ repo: "b", view: "inbox" });
  expect(railKey(key({ code: "KeyR" }), at(null, "home"))).toEqual({ repo: null, view: "repos" });
  expect(railKey(key({ code: "KeyI" }), at(null, "home", { axisRepo: "c" }))).toEqual({ repo: "c", view: "issues" });
  expect(railKey(down, at("a", "issues"))).toEqual({ repo: "b", view: "issues" });
  expect(railKey(up, at("b", "members"))).toEqual({ repo: "a", view: "members" });
  // 端では受けるが移らない（null）。サポートからは ↓ で一覧の 1 件目へ、↑ では移らない
  expect(railKey(up, at("a", "issues"))).toBeNull();
  expect(railKey(down, at("c", "members"))).toBeNull();
  expect(railKey(down, at("_support", "members"))).toEqual({ repo: "a", view: "members" });
  expect(railKey(up, at("_support", "members"))).toBeNull();
  // ホームでは Alt+↑↓ を受けない。一覧が届く前も
  expect(railKey(down, at(null, "home"))).toBeUndefined();
  expect(railKey(down, at("a", "issues", { repos: null }))).toBeUndefined();
  // Alt だけのときに受ける。押し続けたキー、設定の画面、「外から」のシートでは受けない
  for (const k of [{ altKey: false }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { repeat: true }]) expect(railKey(key({ code: "KeyH", ...k }), at("a", "issues"))).toBeUndefined();
  expect(railKey(key({ code: "KeyH" }), at("a", "issues", { settings: true }))).toBeUndefined();
  // 「外から」のシートは、Esc で閉じない間（1 列でイシューの列を上に重ねている）も移らない
  expect(railKey(down, at("a", "issues", { ext: true }))).toBeUndefined();
  expect(railKey(key({ code: "KeyH" }), at("a", "issues", { ext: true, closeExt: null }))).toBeUndefined();
  expect(railKey(key({ code: "KeyX" }), at("a", "issues"))).toBeUndefined();
});
