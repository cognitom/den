#!/usr/bin/env bash
#
# Bash の PreToolUse のフック。`gh pr merge` の判定を den のコマンド（PATH の `den hook merge-check`）に任せる。
# `gh` と `merge`（大文字小文字を問わない）をどちらも含まなければ、ほかのコマンドを遅くしないよう、すぐ何もせずに終わる。
deny() {
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$1"
  exit 0
}
input=$(cat)
grep -q gh <<<"$input" && grep -qi merge <<<"$input" || exit 0
if ! den=$(command -v den); then
  # den が動いている痕跡（ソケットか repos.json）があればブロックする。なければ den のない環境として素通りさせる
  # 付いている環境変数（DEN_SOCKET・DEN_STATE_DIR・DEN_CONFIG_DIR）の場所と、既定の場所を見る
  for mark in \
    ${DEN_SOCKET:+"$DEN_SOCKET"} \
    ${DEN_STATE_DIR:+"$DEN_STATE_DIR/den.sock"} \
    "$HOME/.local/state/den/den.sock" \
    ${DEN_CONFIG_DIR:+"$DEN_CONFIG_DIR/repos.json"} \
    "$HOME/.config/den/repos.json"; do
    [ -e "$mark" ] && deny "den が PATH にありません"
  done
  exit 0
fi
# PATH の相対のエントリで見つかった den（リポジトリの中のものなど）は信じない
[[ "$den" == /* ]] || deny "PATH の den が絶対パスではありません"
# den のコマンドが落ちても素通りさせない
printf '%s' "$input" | "$den" hook merge-check || deny "den に接続できないためブロックしました"
exit 0
