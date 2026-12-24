// リポジトリごとのリビジョン。質問（`daemon.questions_rev`）と指摘（`daemon.findings_rev`）が使う。

import type { Core } from "./core.ts";
import type { Repo } from "../config/repos.ts";

/** リポジトリ（`owner/repo` の小文字）ごとのリビジョン。den の中だけで持つ。 */
export class RepoRevs {
  private readonly revs = new Map<string, number>();

  constructor(private readonly core: Core) {}

  /** リポジトリのリビジョン。まだなければ 0。 */
  of(repo: Repo): number {
    return this.revs.get(repo.fullName.toLowerCase()) ?? 0;
  }

  /** リビジョンを上げ、コンソールに知らせる（`daemon` を載せた人格の一覧を送り直す）。上げた後のリビジョンを返す。 */
  bump(repo: Repo): number {
    const rev = this.of(repo) + 1;
    this.revs.set(repo.fullName.toLowerCase(), rev);
    this.core.bumpPersonas();
    return rev;
  }
}
