// 緊急停止と再開の処理（#1337）。リポジトリの人格と、裏で動かしているコマンドを止め、同じセッションでオンに戻す。
// 停止中の印は `EmergencyStops`、セッションの起動と停止は `PowerDesk`、マージ権は `MergeRights`、お知らせの送信待ちは `NoticeQueue`、人格の状態は `PersonaDesk` に任せる。

import type { Claude } from "../claude/claude.ts";
import { IMPORTANT } from "../state/core.ts";
import { DenError, messageOf } from "../state/errors.ts";
import type { PersonaRef } from "../state/ownership.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { PowerDesk, PowerDeskDeps } from "./power-desk.ts";
import type { Proc, Processes } from "../claude/processes.ts";
import { plainName } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord } from "../state/store.ts";

/** `emergency_stop` の結果。`personas` は止めた人格、`failed` は止めきれなかったか、オンに戻せなかった人格とその理由。 */
export type EmergencyStopResult = { repo: string; repo_full: string; stopped: true; personas: PersonaRef[]; failed: Array<PersonaRef & { message: string }> };

/** `emergency_resume` の結果。 */
export type EmergencyResumeResult = { repo: string; repo_full: string; stopped: false };

/** `backoff` は、見回り（`TickDesk`）と同じものを使う。 */
export type EmergencyDeskDeps = {
  state: State;
  claude: Claude;
  processes: Processes;
  power: PowerDesk;
  backoff: PowerDeskDeps["backoff"];
  personas: PersonaDesk;
};

export class EmergencyDesk {
  private readonly processes: Processes;
  private readonly personas: PersonaDesk;

  constructor(private readonly deps: EmergencyDeskDeps) {
    this.processes = deps.processes;
    this.personas = deps.personas;
  }

  /**
   * コンソールの「緊急停止」（`emergency_stop`。#1337）。リポジトリの、プロセスのある人格を全員止め、裏で動かしているコマンドも止めてから、同じセッションでオンに戻す。
   * ロックと `claude agents` を待たずに、先に停止中と記録し、リポジトリの全人格（プロセスのない人格も）のマージ権を `all` も `issues` も外す（再開しても付け直さない）。
   * 途中で失敗しても、作業の依頼と手が止まったお知らせは届かず、対応中にもできない。停止中にもう一度呼ぶと、同じことをやり直す。
   * 裏のコマンドは、セッションを止めると親が替わって辿れなくなるので、止める前に控える。
   * 1 人で失敗しても残りを続け、`failed` で返す。オンに戻せなかった人格は、手でオフにしたことにはしない（自動復帰がやり直す）。
   * `claude agents` が失敗したプロファイルの人格は、オフラインと分かっていなければ、オンラインとみなして止めにいく。ほかのプロファイルの失敗では止まらない。
   * 立て直しを待っている人格（落ちて、claude か自動復帰がオンに戻す前）は、オンラインと同じに扱う。もともとオフラインの人格はオンにせず、残した裏のコマンドだけを止める。
   * オンラインの人格がいなければ `conflict` で、停止中にもしない（外したマージ権は戻さない）。前から停止中なら断らず、残った裏のコマンドを止める。サポートは `invalid`。
   */
  async emergencyStop(repoName: string): Promise<EmergencyStopResult> {
    const repo = await this.deps.state.core.repoNamed(repoName);
    /** この呼び出しで停止中にしたか。断るときに、前からの停止中は外さない。 */
    let added = false;
    const halt = async () => {
      if (!this.deps.state.stops.has(repo.fullName)) {
        this.deps.state.stops.add(repo.fullName, this.deps.state.core.now());
        added = true;
      }
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      for (const [record] of entries) if (record.repo === repo.name) this.deps.state.mergeRights.reset(record, "緊急停止したため");
      this.deps.state.core.bumpPersonas(); // 止め終わるのを待たずに、コンソールに停止中を出す
      return entries;
    };
    await halt();
    return this.deps.state.core.locked(async () => {
      // ロックを待つ間に、再開したか、マージ権が付いたかもしれない
      const entries = await halt();
      const { byJob, failedGroups } = await this.personas.reachableAgentsOf(entries.map(([record]) => record));
      const members = entries.flatMap(([record]) => {
        if (record.repo !== repo.name) return [];
        const pid = this.personas.processOf(record, byJob);
        const unknown = failedGroups.has(record.group) && record.jobId !== null && !this.personas.offline.has(record.id);
        // 前の見回りでオンラインだったのに落ちた人格。自動復帰の対象でなくても、claude が立て直す。手でオフにした人格と、den が止めた人格（会議の後など。offline に入る）は除く
        const respawning = pid === null && record.jobId !== null && !record.offByHand && !this.personas.offline.has(record.id) && [this.personas.seenOnline.get(record.id), this.personas.respawning.get(record.id)?.jobId].includes(record.jobId);
        const session = this.personas.agentOf(record, byJob)?.sessionId ?? null;
        return [{ record, pid, session, respawning, running: pid !== null || unknown || respawning }];
      });
      const targets = members.filter((member) => member.running);
      if (targets.length === 0 && added) {
        this.deps.state.stops.remove(repo.fullName);
        this.deps.state.core.bumpPersonas();
        throw new DenError("conflict", `${repo.name} にはオンラインの人格がいません`);
      }
      this.deps.state.core.addRepoEvent(repo, "緊急停止した", IMPORTANT);
      for (const { record } of targets) {
        this.deps.backoff.delete(record.id);
        this.deps.state.noticeQueue.drop("nap", record.id);
      }
      // ほかの人格のセッションは、辿った先にいても止めない
      const others = new Set([...byJob.values()].flatMap((agent) => (agent.pid === null ? [] : [agent.pid])));
      // セッションを止めた後では親をたどれないので、先に控える
      const lineage = await this.processes.lineage(others).catch((error: unknown) => {
        console.error("emergency_stop: セッションの親のプロセスを読めません:", error);
        return new Set(others);
      });
      const failed = new Map<string, string>();
      await Promise.all(
        members.map(async (member) => {
          try {
            await this.haltRecord(member, others, lineage);
          } catch (error) {
            failed.set(member.record.id, messageOf(error));
          }
        }),
      );
      for (const { record, running } of members) {
        try {
          // 止められずに残っているセッションには何もしない。枠は、前からオンラインだった分なので数えない
          if (running) await this.deps.power.turnOnRecord(record, repo, undefined, true);
        } catch (error) {
          failed.set(record.id, [failed.get(record.id), `オンに戻せません: ${messageOf(error)}`].filter(Boolean).join("。"));
        }
        const message = failed.get(record.id);
        if (message) this.deps.state.core.addEvent(record, "den", `緊急停止に失敗した: ${message}`, ["den", "alert"]);
      }
      const named = (record: PersonaRecord) => ({ id: record.id, name: plainName(repo, record.role) });
      return {
        repo: repo.name,
        repo_full: repo.fullName,
        stopped: true as const,
        personas: targets.map(({ record }) => named(record)),
        failed: members.flatMap(({ record }) => (failed.has(record.id) ? [{ ...named(record), message: failed.get(record.id)! }] : [])),
      };
    });
  }

  /**
   * 人格のセッション（`pid`。分からなければ null）と、裏で動かしているコマンドを止める。セッションを止められなくても、コマンドは止める。止めきれなければ投げる。
   * `running` でなければ（オフライン）、裏のコマンドだけを止める。`agents` は全員のセッションの pid、`lineage` はそれとその親。
   * `session` は `claude agents` で読んだ今のセッション（`/clear` で替わり、まだ引き継いでいないことがある）。
   */
  private async haltRecord(
    { record, pid, session, respawning, running }: { record: PersonaRecord; pid: number | null; session: string | null; respawning: boolean; running: boolean },
    agents: ReadonlySet<number>,
    lineage: ReadonlySet<number>,
  ): Promise<void> {
    // 自分の pid は除かない（セッションを止められなかったとき、その下で始まったコマンドを見逃さないように）。セッション自身は lineage で除く
    const others = new Set([...agents].filter((agent) => agent !== pid));
    const errors: string[] = [];
    const attempt = async (run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        errors.push(messageOf(error));
      }
    };
    let held: Proc[] = [];
    await attempt(async () => {
      if (pid === null) return;
      held = await this.processes.under(pid, others);
      // セッションが止まるときに SIGTERM がコンテナまで届かないよう、docker のコマンドは先に止める
      await this.processes.killDocker(held);
    });
    if (respawning) {
      // プロセスがないので `PowerDesk.stopRecord` は何もしない。claude が立て直す前に止めておく（もう終わっていて断られても、続ける）
      await this.deps.claude.stop(record.jobId!, this.personas.profile(record).configDir).catch((error: unknown) => console.error(`emergency_stop: ${record.id}: 立て直しを待つセッションを止められません:`, error));
    }
    if (running) await attempt(() => this.deps.power.stopRecord(record));
    await attempt(async () => {
      // 控えた後に始まったコマンドと、親が先に終わったコマンドと、ひと眠りの前のセッションが残したコマンドは、環境変数のセッションの ID で探す
      const ids = new Set([record.sessionId, session].filter((id): id is string => Boolean(id)));
      try {
        for (const id of this.deps.state.core.events.sessionIds(record.id)) ids.add(id);
      } catch (error) {
        errors.push(`前のセッションを読めません: ${messageOf(error)}`); // 今のセッションの分は止める
      }
      const left = await this.processes.stop(held, others, { ids: [...ids], keep: lineage });
      if (left.length > 0) throw new DenError("claude_failed", `裏のコマンドが止まりません: ${left.map((proc) => `${proc.name}（${proc.pid}）`).join("、")}`);
    });
    if (errors.length > 0) throw new DenError("claude_failed", errors.join("。"));
  }

  /** コンソールの緊急停止の「再開」（`emergency_resume`）。停止中から外し、取っておいた作業の依頼を届ける。停止中でなければ何もしない。人格の状態とマージ権は変えない。 */
  async emergencyResume(repoName: string): Promise<EmergencyResumeResult> {
    const repo = await this.deps.state.core.repoNamed(repoName);
    return this.deps.state.core.locked(async () => {
      if (this.deps.state.stops.remove(repo.fullName)) {
        this.deps.state.core.addRepoEvent(repo, "緊急停止から再開した", IMPORTANT);
        this.deps.state.noticeQueue.recheck();
        this.deps.state.core.bumpPersonas();
      }
      return { repo: repo.name, repo_full: repo.fullName, stopped: false as const };
    }, false);
  }
}
