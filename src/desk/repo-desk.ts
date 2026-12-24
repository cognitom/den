// リポジトリの一覧（`repos.json`）の処理。コンソールとサポートが使うツールの、一覧・追加・スキャンの下見・編集・clone。
// ファイルの読み書きと clone は `ReposFile` に任せ、ここでは一覧のリビジョンと記録に反映する。

import type { AddedRepo, CloningRepo, RepoEdit, RepoRow, ReposFile, ScanPreview } from "../config/repos.ts";
import { IMPORTANT } from "../state/core.ts";
import { DenError } from "../state/errors.ts";
import type { State } from "../state/state.ts";

/** `reposFile` は den の設定ファイル `repos.json`。null なら、ツールは `unavailable`。 */
export type RepoDeskDeps = { state: State; reposFile: ReposFile | null };

export class RepoDesk {
  constructor(private readonly deps: RepoDeskDeps) {}

  /**
   * `repos.json` の全項目を、手元に保存先があるかを添えて返す（`list_repos`）。`groups` は編集で選べるプロファイル（null は既定）、
   * `cloning` は追加か clone で `gh repo clone` しているもの。コンソールとサポートから呼ぶ。
   */
  async list(): Promise<{ repos: RepoRow[]; groups: Array<string | null>; cloning: CloningRepo[] }> {
    return this.file().listing();
  }

  /** 載っている項目の保存先がなければ clone する（`clone_repo`）。`repos.json` は書かないが、手元にそろった人格をコンソールに知らせるため一覧のリビジョンを増やす。 */
  async clone(name: string): Promise<RepoRow> {
    const row = await this.file().cloneMissing(name);
    this.deps.state.core.bumpPersonas();
    return row;
  }

  /** `repos.json` に足す（`add_repo`）。`POST /repos` と同じ。一覧のリビジョンは、書いたときに `written` で増える。 */
  async add(fullName: string, dir: string): Promise<AddedRepo> {
    return this.file().add(fullName, dir);
  }

  /** スキャンの下見（`preview_scan`）。`repos.json` には書かない。 */
  async previewScan(dir: string): Promise<ScanPreview> {
    return this.file().previewScan(dir);
  }

  /**
   * `repos.json` の項目の絵文字・表示名・プロファイル・マージを許すブランチ・対象外フォルダを書き換える（`edit_repo`）。一覧のリビジョンは、書いたときに `written` で増える。
   * マージを許すブランチが変わったら、マージ権の変化と同じく、リポジトリの記録に残す。対象外フォルダが変わったら、コンソールに変化量を読み直させる（変化量は読むたびに数える）。
   */
  async edit(name: string, changes: RepoEdit): Promise<RepoRow> {
    const { core, workState } = this.deps.state;
    const before = (await this.file().read()).find((repo) => repo.name === name);
    const row = await this.file().edit(name, changes);
    if (before && row.excluded_dirs.join("\n") !== (before.excludedDirs ?? []).join("\n")) workState.touch(before.fullName);
    if (row.merge_branches.join("\n") !== (before?.mergeBranches ?? []).join("\n")) {
      const text = row.merge_branches.length > 0 ? `マージを許すブランチを ${row.merge_branches.join("、")} にした` : "マージを許すブランチを外した（すべてのブランチ）";
      core.addSharedEvent(row.repo, "merge", text, IMPORTANT);
    }
    return row;
  }

  /** `repos.json` を書いた（リポジトリのツール、`den repos add`・`scan`）。人格の顔ぶれ・名前・プロファイルが変わりうるので、一覧のリビジョンを増やしてコンソールに知らせる。 */
  written(): void {
    this.deps.state.core.bumpPersonas();
  }

  private file(): ReposFile {
    if (!this.deps.reposFile) throw new DenError("unavailable", "この den は repos.json を書き換えられません");
    return this.deps.reposFile;
  }
}
