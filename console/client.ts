// den から読んだ結果を預かる QueryClient の作り方（main.tsx と、ヘッドレス DOM のテスト test/console-dom.tsx が使う）。
import { QueryClient } from "@tanstack/react-query";

/**
 * コンソールの QueryClient。den からの読み込みは、端末の offline の合図では保留しない（networkMode。合図だけが届いて online が来ないことがあり、den には届くことがある）。
 * 保留しないと online での読み直しも既定で止まるので、読めなかったものを online で読み直すことは明示して残す。
 */
export const newQueryClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, networkMode: "always", refetchOnReconnect: true } } });
