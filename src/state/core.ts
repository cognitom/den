// den のどの処理も使うもの。ロック、人格とリポジトリの一覧、人格の記録の保存、記録の追加、変化の知らせと人格の一覧のリビジョン。
// `Manager` と、`Manager` から切り出した処理が、同じ 1 つを受け取って使う。

import { Changes } from "./changes.ts";
import { DenError } from "./errors.ts";
import type { EventDetail, EventKind, Events } from "./events.ts";
import { plainName, type Repo } from "../config/repos.ts";
import type { PersonaRecord, Store } from "./store.ts";
import { isSupport, SUPPORT_ID, SUPPORT_NO_ISSUES, supportRepo } from "../config/support.ts";

/** 大事な区切りの den の記録のタグ。 */
export const IMPORTANT = ["den", "important"];

export type CoreDeps = {
  store: Store;
  events: Events;
  now: () => number;
  /** `repos.json` の全リポジトリ。 */
  repos: () => Promise<Repo[]>;
  /** サポートの作業ディレクトリ。サポートを持たない den では null。 */
  supportDir: string | null;
  dirExists: (path: string) => Promise<boolean>;
};

export class Core {
  readonly store: Store;
  readonly events: Events;
  readonly now: () => number;
  /** 変化の通知（連絡係のお知らせと、コンソールへの変化の送り出し）。 */
  readonly changes = new Changes();
  /** ロックの中の操作が終わるたびに、次の操作の前に走らせるもの（`afterLocked`）。 */
  private readonly afterRuns: Array<() => Promise<void>> = [];
  private queue: Promise<unknown> = Promise.resolve();
  private rev = 0;

  constructor(private readonly deps: CoreDeps) {
    this.store = deps.store;
    this.events = deps.events;
    this.now = deps.now;
  }

  /** 人格の一覧のリビジョン（`personas`）。一覧を作り直して比べずに、変わる所で直接増やす。 */
  get personasRev(): number {
    return this.rev;
  }

  /**
   * 操作は 1 つずつ実行する。枠の計算と起動の間に別の操作が入らないようにする。
   * `bump` なら、操作が終わったときに一覧のリビジョンを増やす。途中で失敗しても、何かを変えた可能性があるので増やす。
   */
  locked<T>(run: () => Promise<T>, bump = true): Promise<T> {
    const watched = this.afterRuns.length > 0 ? () => run().finally(() => this.runAfter()) : run;
    const result = this.queue.then(watched, watched);
    this.queue = result.catch(() => undefined);
    if (!bump) return result;
    return result.finally(() => this.bumpPersonas());
  }

  /**
   * ロックの中の操作が終わるたびに（失敗しても）走らせるものを登録する。`Signal` と違い、次の操作と、操作を頼んだ側は、その終わりを待つ。
   * `Manager` の組み立てで登録する。
   */
  afterLocked(run: () => Promise<void>): void {
    this.afterRuns.push(run);
  }

  /** 登録したもの（`afterLocked`）を、登録した順に走らせる。 */
  private async runAfter(): Promise<void> {
    for (const run of this.afterRuns) await run();
  }

  /** 人格の一覧のリビジョンを 1 増やし、変化を知らせる。 */
  bumpPersonas(): void {
    this.rev++;
    this.changes.notify();
  }

  /** `repos.json` の全リポジトリ（展開先のないものも）。 */
  repos(): Promise<Repo[]> {
    return this.deps.repos();
  }

  /** `repos.json` の短縮名か `owner/repo`（大文字と小文字は区別しない）のリポジトリ。なければ `not_found`。 */
  async repoNamed(repoName: string): Promise<Repo> {
    if (repoName === SUPPORT_ID) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const repos = await this.repos();
    const repo = repos.find((row) => row.name === repoName) ?? repos.find((row) => row.fullName.toLowerCase() === repoName.toLowerCase());
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    return repo;
  }

  /** 展開先があるリポジトリと、サポート（あれば末尾に。作業ディレクトリは起動する前に作るので、あるかは確かめない）。 */
  async availableRepos(): Promise<Repo[]> {
    const repos = await this.repos();
    const exists = await Promise.all(repos.map((repo) => this.deps.dirExists(repo.path)));
    return this.withSupport(repos.filter((_, index) => exists[index]));
  }

  /** 対応中の issue を見るリポジトリ（サポートを除く、短縮名の順）。 */
  async workingRepos(): Promise<Repo[]> {
    return (await this.availableRepos()).filter((repo) => !isSupport(repo)).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** サポートを持つ den なら、そのリポジトリの形（`supportRepo`）。 */
  supportRepo(): Repo | null {
    return this.deps.supportDir === null ? null : supportRepo(this.deps.supportDir);
  }

  withSupport(repos: Repo[]): Repo[] {
    const support = this.supportRepo();
    return support ? [...repos, support] : repos;
  }

  /**
   * 展開先があるリポジトリの、メインと担当の記録。メインは初回に、リポジトリの既定のプロファイルで作る。
   * セッションのないメインのプロファイルは、リポジトリの既定に合わせる。セッションのある人格と、セッションのない担当（設定から戻した担当）は変えない。
   */
  records(repos: Repo[]): Array<[PersonaRecord, Repo]> {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    for (const repo of repos) {
      if (!this.store.get(repo.name)) {
        this.store.put({
          id: repo.name,
          repo: repo.name,
          role: null,
          group: repo.group,
          origin: null,
          offByHand: false,
          sessionId: null,
          jobId: null,
          transcript: null,
        });
      }
    }
    return this.store.all().flatMap((record) => {
      const repo = byName.get(record.repo);
      if (!repo) return [];
      // セッションがまだないメインは、アカウントに縛られていないので、リポジトリの既定に合わせる。
      // セッションのない担当（設定から戻した担当）は、前の開発機で動いていたプロファイルを保つ
      if (record.sessionId === null && record.role === null) record.group = repo.group;
      return [[record, repo] as [PersonaRecord, Repo]];
    });
  }

  /** id で人格を引く。`owner/repo` なら、そのリポジトリのメイン。`anyCase` なら `owner/repo` の大文字と小文字を区別しない（`set_active`）。retire には使わない。 */
  async resolve(id: string, anyCase = false): Promise<[PersonaRecord, Repo]> {
    if (!id.includes("/")) return this.require(id);
    const same = anyCase ? (name: string) => name.toLowerCase() === id.toLowerCase() : (name: string) => name === id;
    const found = this.records(await this.availableRepos()).find(([record, repo]) => record.role === null && same(repo.fullName));
    if (!found) throw new DenError("not_found", `リポジトリが見つかりません: ${id}`);
    return found;
  }

  async require(id: string): Promise<[PersonaRecord, Repo]> {
    const found = this.records(await this.availableRepos()).find(([record]) => record.id === id);
    if (!found) throw new DenError("not_found", `人格が見つかりません: ${id}`);
    return found;
  }

  /** 人格の id から絵文字のない名前（`plainName`）。`repos` にリポジトリのない人格は除く。 */
  personaNames(repos: Repo[]): Map<string, string> {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    return plainPersonaNames(this.store.all().flatMap((record) => (byName.has(record.repo) ? [[record, byName.get(record.repo)!] as [PersonaRecord, Repo]] : [])));
  }

  /**
   * 記録を `personas.json` に保存し、読み取り位置を `den.db` に書く。読み取り位置は保存の後に書く。
   * 間で止まっても、記録の新しいセッションと読み取り位置のセッションが食い違うだけで、新しいセッションを頭から読む（den が始めたセッションの読み方と同じ）。
   */
  async persist(record: PersonaRecord): Promise<void> {
    this.store.put(record);
    await this.store.save();
    this.events.putMark(record.id, record.transcript);
  }

  /** 記録を den.db に足す。その場で書くので、`personas.json` の保存は要らない。書けなくてもログに出すだけで、呼び出し側の操作は止めない。 */
  addEvent(record: PersonaRecord, kind: EventKind, text: string, tags: readonly string[] = ["den"], at = this.now(), url: string | null = null, detail: EventDetail = {}): void {
    try {
      this.events.add(record.id, { at, kind, text, tags: [...tags], url, ...detail });
      this.changes.notify();
    } catch (error) {
      console.error(`events: ${record.id} の記録を書けませんでした（${text}）:`, error);
    }
  }

  /** リポジトリ `repo` の記録を den.db に足す（`addSharedEvent`）。サポートは持たない（呼ばない）。 */
  addRepoEvent(repo: Repo, text: string, tags: readonly string[] = ["den"], url: string | null = null): void {
    this.addSharedEvent(repo.fullName, "den", text, tags, this.now(), url);
  }

  /** リポジトリ `repo`（`owner/repo`）の記録を den.db に足す。`repo` が null なら全体の記録。書けなくてもログに出すだけ。 */
  addSharedEvent(repo: string | null, kind: EventKind, text: string, tags: readonly string[], at = this.now(), url: string | null = null, detail: EventDetail = {}): void {
    try {
      this.events.addShared(repo, { at, kind, text, tags: [...tags], url, ...detail });
      this.changes.notify();
    } catch (error) {
      console.error(`events: ${repo ?? "全体"} の記録を書けませんでした（${text}）:`, error);
    }
  }
}

/** 人格の id から絵文字のない名前。 */
export function plainPersonaNames(entries: Array<[PersonaRecord, Repo]>): Map<string, string> {
  return new Map(entries.map(([record, repo]) => [record.id, plainName(repo, record.role)] as const));
}
