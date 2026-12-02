#!/bin/bash
# イメージの中で root として打つ（just install-test）。den のユーザのログインに当たる用意をして、ガイドの「導入」（docs/guide/getting-started.md）の手順（steps.sh）を den のユーザで流す。
set -eu

# systemd が起き上がるのを待つ（degraded でもよい）。起こした直後は、systemd と D-Bus につながらない
for _ in $(seq 1 100); do
  state="$(timeout 5 systemctl is-system-running --wait 2>/dev/null || true)"
  case "$state" in running | degraded) break ;; esac
  sleep 0.2
done
case "$state" in running | degraded) ;; *) echo "systemd が起き上がりません（${state:-つながらない}）" >&2; exit 1 ;; esac

# ログインしたときと同じく、den のユーザの systemd（user@）を動かす。コンテナにはログインのセッションがないので、Linger で起こす
uid="$(id -u den)"
loginctl enable-linger den
for _ in $(seq 1 50); do
  [ -S "/run/user/$uid/bus" ] && break
  sleep 0.2
done
[ -S "/run/user/$uid/bus" ] || { echo "den のユーザの systemd が起きません" >&2; exit 1; }

exec runuser -u den -- env XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" bash -l /opt/den-test/steps.sh
