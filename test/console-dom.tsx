// コンソールの画面の動きを、bun の中のヘッドレス DOM（happy-dom）で確かめるための道具。test/console-*.test.tsx が、ほかのどの import より先に読む。
// 読むと happy-dom を globalThis に入れる。入れるのはプロセスで 1 度だけで、外さない（入れ直すと、console/history.ts などが読み込み時に付けた
// popstate の受け口が古い Window に残る）。テストのファイルは先頭で useConsoleDom() を呼び、ファイルの終わりにコンソールを閉じて保存した値を消す。
// bun test --parallel（--isolate を含む）ではファイルごとに global を分けるので、ほかのテストのファイルには DOM が漏れない。
// openConsole は、撮影（test/panel/shots.playwright.mjs）と同じ代用品の den（fake-den.mjs の fakeTransport・stub.mjs）と場面（scenes.mjs）で、コンソールを描く。
// ヘッドレス DOM は配置を計算しない（大きさ・位置・見えるか・CSS の値は測れない）ので、測る確かめは撮影に残し、ここではアドレス・履歴・DOM の有無・送ったものを確かめる。
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll } from "bun:test";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://den.test/", width: 1440, height: 960 });
/** ヘッドレス DOM の素の fetch。代用品の den はこれを包むので、開き直すたびにこれに戻してから包む。 */
const plainFetch = window.fetch;

/** テストのファイルの先頭で呼ぶ。ファイルの終わりに、コンソールを閉じて保存した値（localStorage・sessionStorage）を消す。 */
export function useConsoleDom(): void {
  afterAll(() => {
    closeConsole();
    localStorage.clear();
    sessionStorage.clear();
  });
}

const { waitFor } = await import("@testing-library/dom");
const { QueryClient, QueryClientProvider, isServer } = await import("@tanstack/react-query");
// 同じプロセスで DOM を入れる前に console/ や react-query を読んでいたら（--parallel なしで DOM のないテストと続けて回したとき）、
// 読み込み時に DOM がないと決めた部品が残り、画面が正しく動かない。分からない失敗にせず、ここで止める
if (isServer) throw new Error("ヘッドレス DOM を入れる前に react-query を読んだプロセスでは、ヘッドレス DOM のテストを回せません。bun test --parallel で回すか、test/console-*.test.tsx だけを渡してください");
const { StrictMode, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RouterProvider } = await import("react-aria-components");
const { dropStaleLayer, go } = await import("../console/history.ts");
const { App, PortContext } = await import("../console/App.tsx");
const { webPort } = await import("../console/port.ts");
const { fakeTransport } = await import("./panel/fake-den.mjs");
const { stub } = await import("./panel/stub.mjs");

type Root = ReturnType<typeof createRoot>;
type Scene = { scope: string; payloads: unknown; storage?: Record<string, unknown>; client?: unknown };
type Happy = { setViewport(size: { width: number; height: number }): void; setURL(url: string): void };
const happy = () => (window as unknown as { happyDOM: Happy }).happyDOM;
let mounted: Root | null = null;

export type OpenOptions = {
  /** 開くアドレス（/r/den?view=issues など）。 */
  path: string;
  /** 場面（scenes.mjs）。 */
  scene: Scene;
  /** 画面の大きさ。既定は 1440×960。 */
  width?: number;
  height?: number;
  /** 代用品の den を入れる前に入れる、ツールの代用品（shots-store.mjs の fakeCanon など。撮影の addInitScript と同じもの）。 */
  fakes?: (() => void)[];
};

/** 開いているコンソールを片付ける。 */
export function closeConsole(): void {
  mounted?.unmount();
  mounted = null;
  document.body.innerHTML = "";
}

/** コンソールを開き直す。前に開いたものは片付け、保存した値（localStorage）も消す。 */
export async function openConsole({ path, scene, width = 1440, height = 960, fakes = [] }: OpenOptions): Promise<void> {
  closeConsole();
  localStorage.clear();
  sessionStorage.clear();
  happy().setViewport({ width, height });
  happy().setURL(new URL(path, location.origin).href);
  // 前に開いたときの履歴の項目（重ねた層・設定の画面）を持ち越さない
  history.replaceState(null, "");
  await mount(scene, fakes);
}

/** 代用品の den を入れて、コンソールを描く（console/main.tsx と同じ組み方）。 */
async function mount(scene: Scene, fakes: (() => void)[]): Promise<void> {
  document.documentElement.className = "";
  window.fetch = plainFetch;
  fakeTransport();
  for (const fake of fakes) fake();
  stub({ scope: scene.scope, payloads: structuredClone(scene.payloads), storage: scene.storage, client: scene.client });
  dropStaleLayer();
  document.body.innerHTML = `<div id="root"></div>`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });
  mounted = createRoot(document.getElementById("root")!);
  mounted.render(
    createElement(StrictMode, null,
      createElement(PortContext.Provider, { value: webPort() },
        createElement(QueryClientProvider, { client },
          createElement(RouterProvider, { navigate: go, children: createElement(App) })))),
  );
  await until(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0, "リポジトリの一覧が出ない");
}

/** fn が真を返すまで待つ（既定で 3 秒）。待てなければ what を添えて投げる。 */
export async function until<T>(fn: () => T, what: string, timeout = 3000): Promise<T> {
  let got: T | undefined;
  await waitFor(() => {
    got = fn();
    if (!got) throw new Error(what);
  }, { timeout, interval: 10 }).catch(() => {
    throw new Error(`${what}（${location.pathname}${location.search} ${JSON.stringify(history.state)}）`);
  });
  return got as T;
}

/** 少し待つ（描き直しと、代用品の den の答えを待つ）。 */
export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** セレクタの要素。なければ投げる。 */
export function $(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`${selector} がない`);
  return el;
}

/** 要素を押す（指を置いて離すのと同じ順に、pointer と mouse の出来事を送ってから click）。React Aria の押す動きは pointer の出来事で受ける。要素がなければ投げる。 */
export async function press(target: string | Element | null | undefined): Promise<void> {
  const el = typeof target === "string" ? $(target) : target;
  if (!el) throw new Error("押す要素がない");
  const init = { bubbles: true, cancelable: true, composed: true, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", init));
  el.dispatchEvent(new MouseEvent("mousedown", init));
  (el as HTMLElement).focus?.();
  el.dispatchEvent(new PointerEvent("pointerup", init));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.dispatchEvent(new MouseEvent("click", init));
  await settle();
}

/** キーを押す。key は Playwright と同じ書き方（Alt+KeyH・Alt+ArrowDown・Escape など）。宛先はフォーカスのある要素。repeat なら押し続けた形。 */
export async function key(combo: string, { repeat = false } = {}): Promise<void> {
  const parts = combo.split("+");
  const name = parts.pop()!;
  const mods = new Set(parts);
  const code = name;
  // 字のキー（KeyH）の key は、Shift を押していれば大文字、押していなければ小文字（ブラウザと同じ）
  const letter = /^Key[A-Z]$/.test(name) ? name.slice(3) : null;
  const k = letter ? (mods.has("Shift") ? letter : letter.toLowerCase()) : name;
  const target = document.activeElement ?? document.body;
  const init = { key: k, code, altKey: mods.has("Alt"), shiftKey: mods.has("Shift"), ctrlKey: mods.has("Control"), metaKey: mods.has("Meta"), repeat, bubbles: true, cancelable: true, composed: true };
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
  await settle();
}

/** 戻る・進む（popstate が届いて描き直すまで待つ）。 */
export async function back(): Promise<void> {
  history.back();
  await settle(50);
}
export async function forward(): Promise<void> {
  history.forward();
  await settle(50);
}

/** 画面の大きさを替える（resize と、幅の境目の matchMedia の change が届く）。 */
export async function resize(width: number, height: number): Promise<void> {
  happy().setViewport({ width, height });
  await settle(50);
}

/** 今のアドレス（パスとクエリ）。 */
export const here = () => location.pathname + location.search;
