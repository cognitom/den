#!/bin/bash
# ガイドの「導入」（docs/guide/getting-started.md）の手順を上から順に打つ（den のユーザのログインシェルで）。番号はガイドの節の番号。
# 最後に den doctor がすべて ok になり、den がサポートを起こした（偽物の claude に --bg が届いた）かを確かめる。
set -eu
export PATH="$HOME/.local/bin:$PATH"

step() { printf '\n== %s\n' "$*"; }
fail() { echo "失敗: $*" >&2; exit 1; }

step "1. den を入れる"
install -D -m 755 /opt/den-test/den ~/.local/bin/den
den --version
den init
den setup-auth

step "2. コンソールの URL を開く"
# コンテナに Tailscale はないので、tailscale set と tailscale serve は打たない。den web-port が答えるかだけを確かめる
den web-port
den service install
for _ in $(seq 1 100); do
  [ -S ~/.local/state/den/den.sock ] && break
  sleep 0.2
done
[ -S ~/.local/state/den/den.sock ] || { journalctl --user -u den --no-pager -n 40 || true; fail "den のソケットができません"; }
# Linger は、ログインのないコンテナで den のユーザの systemd を起こすために、root が先に付けてある（check.sh）。ここでは付いているかを確かめる
[ "$(loginctl show-user "$USER" --property=Linger --value)" = yes ] || fail "Linger が付いていません"
echo "Linger=yes"

step "3. リポジトリを足す"
den repos scan ~/projects

step "4. プラグインを入れる"
claude plugin marketplace add cognitom/den
claude plugin install den@den

step "5. den doctor で確かめる"
# 連絡係とサポートの起動を待つ（den は起動したときに、まだ起こしていないサポートを起こす）
for _ in $(seq 1 150); do
  grep -q -- '--bg.*support/settings.json' ~/.local/state/fake-claude/calls.log 2>/dev/null && break
  sleep 0.2
done
den doctor || { journalctl --user -u den --no-pager -n 40 || true; fail "den doctor に要対応の項目があります"; }
grep -q -- '--bg.*support/settings.json' ~/.local/state/fake-claude/calls.log || fail "den がサポートを起こしていません"

# 6. スマートフォンで開く は、ブラウザと Tailscale の要る手順なので流さない

step "すべての手順が通りました"
