// 画面を開いている間の、den からの変化の通知のつなぎ方。読み方は stream.ts の follow。
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Port } from "./port.ts";
import { DOWN_AFTER, follow, type Gap, type Link } from "./stream.ts";

/** 今のつながり。down は続けて DOWN_AFTER 回つなげなかったか（つながるまで続く）。retry は待たずにつなぎ直す（失敗の回数は数え直す）。 */
export type DenStream = { link: Link; down: boolean; retry: () => void };

/**
 * 画面を開いている間、SSE を読み続け、今のつながりを返す。ページが隠れている間（visibilitychange）は切り、
 * 見えたら待ちを捨ててすぐつなぎ直す。見え直し・リポジトリの切り替えでつなぎ直したときも、切れてつなぎ直したときと同じものを読み直させる（gap）。端末がつながり直したとき（online）も、つながっていなければすぐつなぎ直す。
 */
export function useDenStream(port: Port, client: QueryClient, repo: string | null): DenStream {
  const [state, setState] = useState<{ link: Link; misses: number }>({ link: "connecting", misses: 0 });
  const [round, setRound] = useState(0);
  const [hidden, setHidden] = useState(() => document.hidden);
  const gap = useRef<Gap>({ missed: false });
  useEffect(() => {
    if (hidden) {
      gap.current.missed = true;
      return;
    }
    const controller = new AbortController();
    // つなぎ直すたびに（「読み直す」・見え直し・リポジトリを替えたとき）、つなげなかった回数も数え直す（帯は、またつなげなかったら出す）
    setState({ link: "connecting", misses: 0 });
    void follow(port, client, repo, (link, misses) => setState({ link, misses }), controller.signal, gap.current);
    return () => controller.abort();
  }, [port, client, repo, round, hidden]);
  const retry = useCallback(() => setRound((n) => n + 1), []);
  const link = state.link;
  useEffect(() => {
    const onVisibility = () => {
      const now = document.hidden;
      setHidden(now);
      // 見えたら、前の回のつなぎと待ちを捨ててつなぎ直す
      if (!now) setRound((n) => n + 1);
    };
    const onOnline = () => {
      if (!document.hidden && link !== "open") setRound((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisibility);
    addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      removeEventListener("online", onOnline);
    };
  }, [link]);
  return { link, down: link !== "open" && state.misses >= DOWN_AFTER, retry };
}
