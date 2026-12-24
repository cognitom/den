#!/usr/bin/env bash
#
# Bash の PostToolUse のフック。`gh issue …`・`gh pr …`・`gh api …`・`git push` の後に、den に issue と PR の再取得を頼む（PATH の `den hook work-refresh`）。
# tool_input（コマンド）に `gh` も `push` も含まなければ、ほかのコマンドを遅くしないよう、すぐ何もせずに終わる。
# tool_response（出力）は見ない。出力に gh や push があるだけで den を起動しないため。den に接続できなくても、PATH に den がなくても失敗にしない。
input=$(cat)
# "tool_input" の後ろから、"tool_response" の前まで（tool_response が前にあっても、後ろだけを見る）
command=${input#*\"tool_input\"}
command=${command%%\"tool_response\"*}
# command は JSON のままなので、行頭とタブの後の gh は `\ngh`・`\tgh` と書かれている。エスケープの文字を gh につなげて読まない
grep -qE '(\b|\\[nrt])gh\b|push' <<<"$command" || exit 0
den=$(command -v den) || exit 0
# PATH の相対のエントリで見つかった den（リポジトリの中のものなど）は呼ばない
[[ "$den" == /* ]] || exit 0
printf '%s' "$input" | "$den" hook work-refresh >/dev/null 2>&1
exit 0
