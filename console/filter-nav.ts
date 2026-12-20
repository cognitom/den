// フィルターの画面（FilterView.tsx）の開き方と戻り方。設定のメニュー（Rail.tsx）とフィルターの画面から使う。
// フィルターの画面は、保存とバックアップ・会議と共有のメモリと同じ設定の画面の層（history.ts の openSettings）に載せる。
// 標準フィルターはカスタムフィルターの上に、ログフィルターの Bash の行からはカスタムフィルターをその上に積む（「‹」で下の画面に戻る。history.ts の sunder・sback）。
import type { FilterPage } from "./filter-model.ts";
import { backSettings, openSettings, settingsNow } from "./history.ts";

/** 最後の移り方。back は戻る（「‹」で積んだ下の画面に戻ったときも、履歴を戻るので back）、open はここから開いた。 */
let last: "back" | "open" = "open";
if (typeof addEventListener === "function") addEventListener("popstate", () => (last = "back"));
/** フィルターの画面の最後の移りが、戻る（積んだ下の画面に着いた）だったか。メニューやリンクで開いた移りなら false。 */
export const cameBack = (): boolean => last === "back";

/**
 * 設定のメニューからフィルターの画面 to を開く。開いていなければ積み、ほかの設定の画面の上なら置き換える（ログフィルターの上でカスタムフィルターを選んだときは積む）。
 * 積んだ標準フィルターの上でカスタムフィルターを選んだら、標準フィルター（と重ねたドロワー）の分だけ戻る。同じ画面なら、重ねたドロワーを閉じるだけ（openSettings）。
 */
export function openFilter(to: FilterPage): void {
  const { settings: from, sunder } = settingsNow();
  if (to === "custom" && from === "std" && sunder === "custom") return backSettings();
  last = "open";
  openSettings(to, to === "custom" && from === "log");
}

/** 画面の中から、その上にフィルターの画面 to を積んで開く（カスタムフィルターの「標準フィルター」、ログフィルターの Bash の行）。 */
export function stackFilter(to: FilterPage): void {
  last = "open";
  openSettings(to, true);
}

/**
 * 「‹」。積んだ下の画面（標準フィルターならカスタムフィルター、Bash の行から開いたカスタムフィルターならログフィルター）に戻るか、設定の画面を閉じる（ログフィルターは、積んだ分をまとめて戻る）。
 * 積んだ下の画面の印がない標準フィルター（ほかから置き換えた）は、カスタムフィルターに置き換える。
 */
export function backFrom(page: FilterPage): void {
  const { sunder } = settingsNow();
  if (page === "std" && !sunder) {
    last = "open";
    return openSettings("custom");
  }
  backSettings();
}
