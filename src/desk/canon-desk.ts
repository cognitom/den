// 設定のバックアップの処理。設定（`~/.config/den/`）の 1 日 1 回のコミットと push、GitHub のつなぎ先の付け外し、push の一時停止と再開、外したリポジトリのメモリと日記の片付け。
// git と GitHub の操作は `Canon` に任せる。人格たちのひと眠りが済んだかは、見回り（`TickDesk`）が `NapDesk` で見て `napsDone` に入れる。

import { join, resolve } from "node:path";
import { type Canon, type CanonConnected, CANON_MESSAGE_PREFIX, canonPersonas, CanonPushError, type CanonPushState, type CanonRemote, type CanonVisibility, pruneLocalHandoffs } from "../config/canon.ts";
import { DenError, messageOf } from "../state/errors.ts";
import { localDay } from "../config/liaison.ts";
import { pruneMemory } from "../config/memory.ts";
import { type ReposFile, tilde } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { Store } from "../state/store.ts";
import { SUPPORT_ID } from "../config/support.ts";

/** 設定のコミットに失敗したら、やり直すまでおく長さ。 */
const CANON_RETRY_MS = 60 * 60_000;

export type CanonDeskDeps = {
  state: State;
  /** den の設定。設定の git を持たない den では null。 */
  canon: Canon | null;
  /** den の設定ファイル `repos.json`。なければ、外したリポジトリの片付けをしない。 */
  reposFile: ReposFile | null;
  /** 人格のメモリの置き場所（`ManagerOptions.memoryRoot`）。なければ null。 */
  memoryRoot: string | null;
  /** 手元の日時付きの日記の置き場所（`ManagerOptions.handoffDir`）。 */
  handoffDir: string;
  /** 場所を返すとき、ここを `~` に縮める。 */
  home?: string;
};

export class CanonDesk {
  private readonly store: Store;
  private readonly now: () => number;
  /** 最後の見回りで、人格たちのひと眠りが済んでいたか（`NapDesk.napsSettled`）と、判定した日。設定のコミットの頃合いに使う。 */
  napsDone: { day: string; settled: boolean } | null = null;
  /** 設定を最後にコミットした（変わりがなく、しなかったも含む）日。undefined はまだ git から読んでいない。 */
  private canonDay: string | null | undefined;
  /** 走っている設定のコミット（と push）。重ねて走らせない。 */
  private canonRun: Promise<void> | null = null;
  /** まだ push していない（コミットの後で push に失敗した）。フラグはメモリにしかないので、起動して最初の機会にも 1 回 push を試す。 */
  private canonPush = true;
  /** 設定のコミット（最後にコミットした日の読み取りを含む）に失敗したら、この時刻までやり直さない。 */
  private commitRetryAt: number | null = null;
  /** 設定の push に失敗したら、この時刻までやり直さない。 */
  private pushRetryAt: number | null = null;
  /** 記録の送り直す時刻を `pushRetryAt` に戻したか（`restorePushRetry`。起動して最初の 1 回だけ）。 */
  private pushRestored = false;

  constructor(private readonly deps: CanonDeskDeps) {
    this.store = deps.state.core.store;
    this.now = deps.state.core.now;
  }

  /** ひと眠りが済んだかの判定が要るか。設定の git を持たないか、`today` のコミットが済み、push も残っていなければ要らない。 */
  needsNaps(today: string): boolean {
    return this.deps.canon !== null && !(this.canonDay === today && !this.canonPush);
  }

  /**
   * 設定（`~/.config/den/`）を 1 日に 1 回コミットする。その日まだコミットしておらず、最後の見回りで人格たちのひと眠りが済んでいたら、
   * 決まったファイルだけをコミットし（変わりがなければしない）、リモートがあれば push する。コミットが通ればその日は済んだとし、push に失敗したら push だけを 1 時間おいてやり直す。
   * 起動して最初の機会には、コミットの頃合いでなくても push を 1 回試す（前の den が push し損ねたコミットを送る）。ただし、送った記録に送り直す時刻があれば、その時刻まで待つ。
   * 送るのを止めていれば（`Canon.sync`。`setCanonSync`）、コミットはしても push しない。
   * 最後にコミットした日は、起動して初めて見るときに git の den のコミットの件名（`den: <YYYY-MM-DD>`）の日付から読む（起動し直しても同じ日に重ねない）。読めなかったら、コミットに失敗したのと同じく 1 時間おいてやり直す。
   * 走っている間に呼んだら、走っているものを返す（重ねない）。
   */
  commitCanon(): Promise<void> {
    const { canon } = this.deps;
    if (!canon || (!this.napsDone?.settled && !this.canonPush)) return Promise.resolve();
    this.canonRun ??= this.runCanon(canon).finally(() => {
      this.canonRun = null;
    });
    return this.canonRun;
  }

  /**
   * 設定のつなぎ先（`remote`）と、gh の今のアカウント（`account`。つなぐ先の名前を示すのに使う。読めなければ null）と、
   * つなぎ先の GitHub のリポジトリの今の公開範囲（`visibility`。読むたびに GitHub から取る。読めなければ null）と、送った様子（`push`。つないでいなければ null）。
   * `dir` は設定の手元の場所（ホームの下なら `~/…`。コンソールの「保存とバックアップ」の画面に出す）。設定がない den では `unavailable`。
   */
  async canonRemote(): Promise<{ dir: string; remote: CanonRemote | null; sync: boolean | null; account: string | null; visibility: CanonVisibility | null; push: CanonPushState | null }> {
    const canon = this.requireCanon();
    const dir = tilde(canon.dir, this.deps.home);
    // gh の問い合わせ（account と visibility）は重ねて待つ。remote を待つ間に account が失敗しても、受け手のない失敗にしない
    const account = canon.account();
    account.catch(() => undefined);
    const syncing = readSync(canon);
    const [remote, sync] = await Promise.all([canon.remote(), syncing]);
    if (!remote) return { dir, remote, sync, account: await account, visibility: null, push: null };
    const [accountName, visibility, push] = await Promise.all([account, canon.visibility(remote), this.canonPushState(canon, remote, sync)]);
    return { dir, remote, sync, account: accountName, visibility, push };
  }

  /**
   * つなぎ先 `remote` に設定を送った様子（`CanonPushState`）。止めている（`sync` が false）間は、送っていないコミットがあれば（送れなかった失敗があっても）`paused`。
   * 今のコミットか記録を読めなければ null（ログに出す）。
   */
  private async canonPushState(canon: Canon, remote: CanonRemote, sync: boolean | null): Promise<CanonPushState | null> {
    try {
      const [head, record] = await Promise.all([canon.head(), canon.pushRecord(remote)]);
      // 今のコミットまで送れていれば、後の push の失敗は送り直し待ちにしない。止めていれば、送り直し待ちの失敗があっても paused
      const state: CanonPushState["state"] = !head
        ? "no_commits"
        : record?.commit === head
          ? "pushed"
          : sync === false
            ? "paused"
            : record !== null && record.error !== null
              ? "pending"
              : "unsent";
      const pending = state === "pending";
      return { state, pushed_at: record?.at ?? null, error: pending ? record!.error : null, retry_at: pending ? record!.retry_at : null };
    } catch (error) {
      console.error("canon: push のステータスを読めません:", error);
      return null;
    }
  }

  /**
   * 起動して初めて push を考えるときに、記録の送り直す時刻（前の den が送れなかった）を `pushRetryAt` に戻す。表示の時刻と同じに送り直す。
   * 記録を読めなければ戻さない（すぐ送り直す）。
   */
  private async restorePushRetry(canon: Canon): Promise<void> {
    this.pushRestored = true;
    try {
      const remote = await canon.remote();
      const record = remote ? await canon.pushRecord(remote) : null;
      if (record && record.error !== null && record.retry_at !== null && this.pushRetryAt === null) this.pushRetryAt = record.retry_at;
    } catch (error) {
      console.error("canon: リトライする時刻を読めません:", error);
    }
  }

  /** push に失敗した。失敗した時刻から 1 時間おいてやり直す（git push の失敗なら、`Canon.push` が記録に書いた送り直す時刻）。 */
  private pushFailed(error: unknown): void {
    this.pushRestored = true;
    this.canonPush = true;
    this.pushRetryAt = error instanceof CanonPushError ? error.retryAt : this.now() + CANON_RETRY_MS;
  }

  /** 設定を最初のリモートに push し（`Canon.push`）、そのリモートを返す（送らなければ null）。送れた時刻と送り直す時刻は den の時計で決める。送れなければ、送り直す時刻を決めて投げる。 */
  private async pushCanon(canon: Canon): Promise<string | null> {
    try {
      const remote = await canon.push(() => this.now(), CANON_RETRY_MS);
      this.pushDone();
      if (remote) console.log(`canon: ${remote} に push しました`);
      return remote;
    } catch (error) {
      this.pushFailed(error);
      throw error;
    }
  }

  /** push が済んだ（つなぎ先かコミットがなく、送らなかったも含む）。 */
  private pushDone(): void {
    this.pushRestored = true;
    this.canonPush = false;
    this.pushRetryAt = null;
  }

  /**
   * 設定を GitHub のリポジトリ `fullName` につなぎ（なければ `visibility` で作る。`Canon.connect`）、送っていれば（`sync`）すぐ push を試す（送れた様子は `canonRemote` の `push`）。
   * ほかのつなぎ先から替えられるのは、送るのを止めているときだけ（送っていれば `conflict`）。止めていれば push しない（再開したら送る）。
   * push できなくてもつないだままにし、`push_error` に理由を返して、1 時間おいてやり直す。まだコミットがなければ push せず、次のコミットの後に push する。
   * 設定のコミットと push が走っていれば、終わるのを待ってから始める（重ねない）。
   */
  connectCanon(fullName: string, visibility: unknown): Promise<CanonConnected & { sync: boolean; pushed: boolean; push_error: string | null }> {
    return this.exclusiveCanon(async (canon) => {
      const sync = await canon.sync();
      const connected = await canon.connect(fullName, visibility, !sync);
      // 付け替えたら、前のつなぎ先の送り直し待ちを当てない
      if (connected.replaced) this.pushRetryAt = null;
      if (!sync) return { ...connected, sync, pushed: false, push_error: null };
      return { ...connected, sync, ...(await this.pushNow(canon)) };
    });
  }

  /** すぐ push を試す（つないだとき、再開したとき）。送れなくても投げず、`push_error` に理由を返して 1 時間おいてやり直す。 */
  private async pushNow(canon: Canon): Promise<{ pushed: boolean; push_error: string | null }> {
    try {
      return { pushed: (await this.pushCanon(canon)) !== null, push_error: null };
    } catch (error) {
      console.error("canon:", error);
      return { pushed: false, push_error: messageOf(error) };
    }
  }

  /**
   * 設定を GitHub に送るのを、つなぎ先を残したまま止める（`sync` が false）・再開する（true）。ON/OFF は設定の `.git/config` に書き、den を起動し直しても残る。
   * 止めている間は、コミットの後も push しない。OFF から ON に変わったら、同じつなぎ先へすぐ push を試す（`connectCanon` と同じく、送れなければ `push_error` に理由を返す）。
   * もう ON なら push しない（送り直し待ちの時刻を飛ばさない）。前の ON/OFF を読めなければ、変わったとする。
   * `changed` は ON/OFF が変わったか、`connected` はつなぎ先があるか。つないでいなくても書ける（後でつないだときに効く）。設定のコミットと push と重ねない。
   */
  async setCanonSync(sync: unknown): Promise<{ sync: boolean; changed: boolean; connected: boolean; pushed: boolean; push_error: string | null }> {
    if (typeof sync !== "boolean") throw new DenError("invalid", "sync は true か false です");
    return this.exclusiveCanon(async (canon) => {
      const before = await readSync(canon);
      await canon.setSync(sync);
      const connected = (await canon.remote()) !== null;
      const changed = before !== sync;
      if (changed) console.log(`canon: GitHub への push を${sync ? "再開" : "一時停止"}しました`);
      if (!sync || !changed) return { sync, changed, connected, pushed: false, push_error: null };
      // 止めている間に覚えた送り直す時刻は待たない
      this.pushRetryAt = null;
      return { sync, changed, connected, ...(await this.pushNow(canon)) };
    });
  }

  /** 設定のつなぎ先を外し、外したつなぎ先（`removed`。なければ null）を返す。GitHub のリポジトリは消さない。送り直し待ちは忘れる。 */
  disconnectCanon(): Promise<{ removed: CanonRemote | null }> {
    return this.exclusiveCanon(async (canon) => {
      const removed = await canon.disconnect();
      if (removed) {
        this.pushRestored = true;
        this.pushRetryAt = null;
        // 送った記録（`.git/den-push.json`）も消す（同じ名前で作り直したリポジトリに古い記録を当てない）。消せなくても外すのは済んでいるので、ログに出すだけ（つなぐときにも消す）
        await canon.forgetPush().catch((error: unknown) => console.error("canon: push のステータスを消せません:", error));
      }
      return { removed };
    });
  }

  private requireCanon(): Canon {
    if (!this.deps.canon) throw new DenError("unavailable", "この den は設定の git を持ちません");
    return this.deps.canon;
  }

  /** 設定のコミットと push（`canonRun`）と重ねずに `work` を走らせる。走っている間は `canonRun` に載せ、見回りのコミットを待たせる。設定がない den では `unavailable`。 */
  private async exclusiveCanon<T>(work: (canon: Canon) => Promise<T>): Promise<T> {
    const canon = this.requireCanon();
    while (this.canonRun) await this.canonRun.catch(() => undefined);
    const run = work(canon);
    const done: Promise<void> = run.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.canonRun === done) this.canonRun = null;
    });
    this.canonRun = done;
    return run;
  }

  private async runCanon(canon: Canon): Promise<void> {
    const now = this.now();
    const today = localDay(now);
    // 判定はその日のものだけを使う（日をまたいだ直後に、前の日の判定でコミットしない）
    if (this.napsDone?.settled && this.napsDone.day === today && !(this.commitRetryAt !== null && now < this.commitRetryAt)) {
      try {
        if (this.canonDay === undefined) this.canonDay = await canon.lastCommitDay();
        if (this.canonDay !== today) {
          const result = await canon.commit(canonPersonas(this.store.all()), `${CANON_MESSAGE_PREFIX}${today}`);
          this.canonDay = today;
          this.canonPush = true;
          if (result.committed) console.log(`canon: ${canon.dir} をコミットしました`);
          // コミットに入れてから消す（消したことは次のコミットに入り、git の履歴から戻せる）。消せなくても、コミットは済んだとする
          await this.pruneRemoved().catch((error: unknown) => console.error("canon: 削除したリポジトリのメモリと日記を消せません:", error));
        }
        this.commitRetryAt = null;
      } catch (error) {
        this.commitRetryAt = now + CANON_RETRY_MS;
        throw error;
      }
    }
    if (!this.pushRestored) await this.restorePushRetry(canon);
    if (!this.canonPush || (this.pushRetryAt !== null && now < this.pushRetryAt)) return;
    // 送るのを止めていれば、push は済んだことにする（再開したときにすぐ送る）。読めなければ push の失敗と同じく 1 時間おいてやり直す
    const sync = await canon.sync().catch((error: unknown) => {
      this.pushFailed(error);
      throw error;
    });
    if (sync) await this.pushCanon(canon);
    else this.pushDone();
  }

  /**
   * 設定のコミットの直後に、外したものを消す。`repos.json` に書かれていない短縮名のメモリの場所（`<memoryRoot>/<短縮名>/`）と、
   * 人格の記録にいないか、`repos.json` に書かれていないリポジトリの人格の日記（設定の `handoffs/<id>.md` と、手元の日時付きのもの）。人格の記録は残す。
   * 次のときは何も消さない: den の読む `repos.json` が設定の場所（`<設定のディレクトリ>/repos.json`）でない、`repos.json` の短縮名を言い切れない（`listedNames` が null）、
   * セッションを持つ人格が 1 つもない（設定から戻す途中で、人格の記録がまだ揃っていない）。
   */
  private async pruneRemoved(): Promise<void> {
    const { canon, reposFile: file, memoryRoot, handoffDir } = this.deps;
    if (!file || !canon || resolve(file.file) !== resolve(join(canon.dir, "repos.json"))) return;
    const names = await file.listedNames();
    if (!names) return;
    const records = this.store.all();
    if (!records.some((record) => record.sessionId)) return;
    if (memoryRoot) {
      const removed = await pruneMemory(resolve(memoryRoot), names);
      if (removed.length > 0) console.log(`memory: 一覧から削除したリポジトリのメモリを消しました: ${removed.join("、")}`);
    }
    // サポートはリポジトリに属さないので、repos.json になくても日記を残す
    const ids = new Set(records.filter((record) => names.has(record.repo) || record.repo === SUPPORT_ID).map((record) => record.id));
    const removed = [...(await canon.pruneHandoffs(ids)), ...(await pruneLocalHandoffs(resolve(handoffDir), ids))];
    if (removed.length > 0) console.log(`handoffs: 削除した人格の日記を ${removed.length} 本消しました`);
  }
}

/** 設定を送るか（ON/OFF）。読めなければ null（ログに出す）。 */
function readSync(canon: Canon): Promise<boolean | null> {
  return canon.sync().catch((error: unknown) => {
    console.error("canon: push するか（ON/OFF）を読めません:", error);
    return null;
  });
}
