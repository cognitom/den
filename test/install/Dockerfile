# まっさらな状態からの入れ方を流すイメージ（just install-test）。systemd を PID 1 で動かす。
# den の実行ファイル・プラグイン・偽物の claude と gh はコピーし、ホストのディレクトリはマウントしない。
FROM ubuntu:24.04

ENV container=docker
RUN apt-get update \
  && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session git python3 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# den を入れるユーザ。手順はこのユーザで打つ
RUN useradd -m -s /bin/bash den

# 入れる den と、claude plugin install が入れるプラグイン（den のリポジトリの plugin/）
ARG PLUGIN_SHA=0000000000000000000000000000000000000000
COPY dist/den /opt/den-test/den
COPY plugin /opt/den-test/plugin
RUN echo "$PLUGIN_SHA" > /opt/den-test/plugin-sha

# サインインの要る本物の代わりに、決まった答えを返す偽物
COPY test/install/fake-claude /usr/local/bin/claude
COPY test/install/fake-gh /usr/local/bin/gh
COPY test/install/check.sh test/install/steps.sh /opt/den-test/
RUN chmod 755 /usr/local/bin/claude /usr/local/bin/gh /opt/den-test/check.sh /opt/den-test/steps.sh /opt/den-test/den

# den repos scan で検出する、clone 済みのリポジトリ
RUN su den -c 'git init -q ~/projects/sample && git -C ~/projects/sample remote add origin https://github.com/den-test/sample.git'

# Claude Code にサインインした後の状態（den はディレクトリを trust にするとき ~/.claude.json を書き換える）
RUN su den -c 'echo "{}" > ~/.claude.json && chmod 600 ~/.claude.json'

STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
