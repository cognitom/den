// den のバージョン（ビルド番号）。`just build` がホストの git から番号を取り、環境変数 DEN_COMMIT でビルドに渡す。
// src/maintenance/build.ts がマクロとして呼び、ビルドのとき（bun test では読み込むとき）の値を埋め込む。

export type BuildInfo = {
  /** ビルドしたコミットの短い番号。追跡しているファイルに変更があれば `-dirty` が付く。番号を渡さずにビルドしたときは `dev`。 */
  commit: string;
  /** ビルドした時刻（ミリ秒）。番号を渡したときだけある。 */
  built_at?: number;
};

/** den の本体に埋め込んだコンソールの内容のバージョンを足したバージョン。`list_personas` の `daemon.build` と、コンソールの `window.DEN_BUILD`。 */
export type PanelBuildInfo = BuildInfo & {
  /** 埋め込んだコンソールの内容のバージョン。コンソールの JS と CSS の内容から決まる。コンソールが、読み直すかを決めるのに比べる。 */
  console: string;
  /** console と同じ値。前のコンソール（panel/）を開いたままのページが、これを比べて読み直す。 */
  panel: string;
};

/** 環境変数からバージョンを決める。DEN_COMMIT があればその番号と今の時刻、なければ `{ commit: "dev" }`。 */
export function buildInfo(env: Record<string, string | undefined> = process.env, now: number = Date.now()): BuildInfo {
  const commit = env.DEN_COMMIT?.trim();
  return commit ? { commit, built_at: now } : { commit: "dev" };
}

/** `den --version` が出す 1 行。 */
export function versionText(build: BuildInfo): string {
  return JSON.stringify(build);
}
