// 「アカウント」の画面（AccountView.tsx）が den から読むもの。den が見張る Claude のプロファイルと、そのサインインの様子（list_signins）。
// - den はプロファイルごとに claude auth status を走らせるので、読むのは画面を開いたとき（前に読んでから 60 秒より後）と「読み直す」を押したときだけ。
//   フォーカスや den の変化の通知では読み直さない。
import { useQuery } from "@tanstack/react-query";
import { usePort } from "./data.ts";
import { settingsFailed } from "./repos-data.ts";
import { type SigninProfile, signinsOf } from "./settings-model.ts";

export function useSignins() {
  const port = usePort();
  const query = useQuery({
    queryKey: ["signins"],
    queryFn: async ({ signal }) => signinsOf((await port.call<{ profiles?: unknown }>("list_signins", {}, { signal })).payload),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return {
    profiles: (query.data ?? null) as SigninProfile[] | null,
    err: query.isError && !query.isFetching ? settingsFailed(query.error, "読み込み") : "",
    retry: () => void query.refetch(),
  };
}
export type Signins = ReturnType<typeof useSignins>;
