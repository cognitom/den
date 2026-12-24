// 緊急停止中の帯と「再開」（#1337）。リポジトリの画面のカードの中、イシューの一覧と担当の画面の見出しの下、ホームのタイムラインの見出しの下（#1456）に出す。
// 停止中かは、SSE で届く den の様子（daemon.emergency_stops）で決める。再開したら、den が送ってくる様子で帯が消える。
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button.tsx";
import { usePort } from "./data.ts";
import type { Daemon, PersonaList } from "./den.ts";
import { StopIcon } from "./icons.tsx";
import { emojiOf } from "./repos-model.ts";
import { toast } from "./Toast.tsx";
import { STOP_HOLD_MS, failedText } from "./work-data.ts";
import styles from "./StopBand.module.css";

/** リポジトリ（短縮名）が緊急停止中か。 */
export const isStopped = (daemon: Daemon | undefined, repo: string): boolean => daemon?.emergency_stops?.includes(repo) ?? false;

/** 「再開」が通った後の防ぎ。until の時刻（performance.now）まで、「再開」を受け付けない。 */
type Hold = { until: number };

/** 帯。停止中でなければ何も出さない。inset はカードの中に置く形。title は「再開」の読み上げに添えるリポジトリの名前。 */
export function StopBand({ daemon, repo, title = repo, inset = false }: { daemon: Daemon | undefined; repo: string; title?: string; inset?: boolean }) {
  const hold = useRef<Hold>({ until: 0 }).current;
  if (!isStopped(daemon, repo)) return null;
  return (
    <div className={inset ? `${styles.band} ${styles.inset}` : styles.band} data-testid="stop-band">
      <StopRow repo={repo} title={title} hold={hold}>
        <span className={styles.text}>緊急停止中</span>
      </StopRow>
    </div>
  );
}

/**
 * ホームの帯。緊急停止中のリポジトリを 1 つの箱に 1 行ずつ、den が返す順で並べる。1 つもなければ何も出さない。
 * 「再開」が通ってからと、行が消えてから STOP_HOLD_MS の間は、どの行の「再開」も受け付けない（素早い 2 度押しの 2 度目が、上がってきた隣の行に当たって再開しないように）。
 */
export function StopBands({ list }: { list: PersonaList | undefined }) {
  const stops = list?.daemon?.emergency_stops ?? [];
  const hold = useRef<Hold>({ until: 0 }).current;
  const before = useRef(stops);
  useLayoutEffect(() => {
    if (before.current.some((repo) => !stops.includes(repo))) hold.until = performance.now() + STOP_HOLD_MS;
    before.current = stops;
  });
  if (!stops.length) return null;
  return (
    <div className={styles.band} data-testid="stop-bands">
      {stops.map((repo) => {
        const main = list!.personas.find((p) => p.repo === repo && !p.role);
        const title = main?.display_name || repo;
        return (
          <StopRow key={repo} repo={repo} title={title} hold={hold}>
            <span className={styles.text}>
              <span aria-hidden="true">{emojiOf({ emoji: main?.emoji ?? "" })}</span>
              <b className={styles.name} title={title}>{title}</b>
              <span className={styles.state}>緊急停止中</span>
            </span>
          </StopRow>
        );
      })}
    </div>
  );
}

/** 帯の 1 行。停止のアイコン、children、「再開」。hold の間は、押しても送らない（見た目は変えない）。 */
function StopRow({ repo, title, hold, children }: { repo: string; title: string; hold: Hold; children: ReactNode }) {
  const port = usePort();
  const [busy, setBusy] = useState(false);
  const locked = useRef(false); // 素早く 2 度押しても 1 回だけ送る
  const resume = async () => {
    if (locked.current || performance.now() < hold.until) return;
    locked.current = true;
    setBusy(true);
    try {
      await port.call("emergency_resume", { repo });
      hold.until = performance.now() + STOP_HOLD_MS; // 行が消える知らせが返事より後に届くまでの間も防ぐ
    } catch (error) {
      toast(failedText(error, "再開"));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <div className={styles.row} data-stop-repo={repo}>
      <StopIcon />
      {children}
      <Button small className={styles.resume} aria-label={`${title} を再開`} isPending={busy} onPress={() => void resume()}>
        再開
      </Button>
    </div>
  );
}
