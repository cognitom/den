# den を作る側のレシピ。一覧は just --list。使う人向けの導入は docs/guide/getting-started.md。
#
# リポジトリからビルドして置く: just install と just build で dist/den を作り、
# PATH の通った場所に den の名前でシンボリックリンクで置く（例: ln -s ~/projects/den/dist/den ~/.local/bin/den）。
# 続きはガイドの「導入」（den init から）。
#
# 開発中のフラグ: シェルに export DEN_DEV=1 と export DEN_REPO_DIR=<den のリポジトリ> を書く。
# 開発中だけ、den doctor が開発用のチェック（PATH の den と入れたプラグインが main より古くないか、など）をする。
#
# レシピは素の bun と node のコマンドで、コンテナの中でもホストでも、同じコマンドで打つ。先に just install。
# bun が PATH に要る（撮影の shots・mocks・events-check は node と playwright のブラウザも）。bun をコンテナに入れているなら、例えば polar shim just build のように打つ。

socket := env("DEN_SOCKET", home_directory() / ".local/state/den/den.sock")

# 開発でだけ使うレシピ（release・plugin-update）。公開のリポジトリには写さないので、なくても残りのレシピは動く。
import? 'dev.just'

default:
    @just --list

install:
    bun install

typecheck:
    bun run typecheck

test:
    bun run test

# src/ か panel/ を直したら、マージしてから just build と just restart。ツールを増減したら、その後に開いているセッションで /mcp から den に接続し直す。
# ソースが変わったら回す（den doctor がビルドと HEAD の違いを要対応にする）。文書だけの変更なら要らない。
# 版のコミットの短い番号をホストの git から取り、DEN_COMMIT で渡す。追跡しているファイルに変更があれば -dirty を付ける（追跡外のファイルは数えない）。
# 番号は引数の既定値で取るので、git が失敗すればビルドの前に止まる。シェバンにしない（just が一時ファイルを書けないサンドボックスでも打てるように）。
# bun をコンテナで動かすときなどに DEN_COMMIT が届かないと、版が dev のまま黙ってビルドされる。渡した番号が dist/den --version に入っていなければ止める（just build '' のように番号を渡さなければ確かめない）。
# 作業ツリーが main 以外のブランチ（detached HEAD も）なら、ビルドの前に止める。切り替えたまま build・restart すると、マージ前の中身で den が動くため。
# PR のブランチでビルドしたいとき（担当の確かめなど）は、DEN_BUILD_ANY_BRANCH=1 just build と打てば止めずにビルドする。
# den をビルドして dist/den を作る。
build commit=`git describe --always --dirty --abbrev=7 --exclude='*'`:
    @test "${DEN_BUILD_ANY_BRANCH:-}" = 1 || test "$(git symbolic-ref --short -q HEAD)" = main || { echo "ブランチが main ではない（$(git symbolic-ref --short -q HEAD || echo detached HEAD)）ので、ビルドしません。main に切り替えるか、このブランチでビルドするなら DEN_BUILD_ANY_BRANCH=1 just build" >&2; exit 1; }
    DEN_COMMIT={{quote(commit)}} bun run build
    @test -z {{quote(commit)}} || dist/den --version | grep -qF {{quote('"commit":"' + commit + '"')}} || { echo "dist/den に版の番号（{{commit}}）が入っていません（DEN_COMMIT が bun に届いていない）: $(dist/den --version)" >&2; exit 1; }

check:
    bun run check

# test/scripts のテスト（プラグインのスクリプトなど）。bun のコンテナに python3 はないので、ホストの python3 で走らせる。
script-test:
    python3 -m unittest discover -s test/scripts -t test/scripts

# 管理盤の JS をまとめて dist/panel.js に書き出す。
panel:
    bun run panel

# 管理盤を幅 360px と 700px（ウェブの口の盤は 1000px も）で撮り、横スクロールを確かめる。ここまでは小さな画面（1 倍）で撮り、大きな画面（画面の長い辺が 1200px 以上。0.875 倍）は列を並べる形（Windows の 1440×960 と 90 度回した 960×1440）、1440px とタブレットで撮る。
# ウェブの口の盤は、折りたたみ端末（Pixel 10 Fold の開いた 883×852・閉じた 444×970 と大きさの変化）、
# 切り欠き（safe-area）、つながらないとき（service worker）も撮る。画像は .shots/ に出る。先に JS をまとめる。
# 場面 × 大きさを 1 つの仕事にして、いくつかのブラウザで同時に撮る。同時に撮る数は --jobs <数>（-j <数>）で、既定は CPU の数。
# 結果は並べた順に出し、撮り終えたら撮った枚数とかかった時間を出す。
# 場面の名前（画像の名前の先頭。前方一致）を渡すと、その場面だけを撮る。カンマ区切りで複数（ほかの画像は前のまま残る）。
# リポジトリの画面は repos、保存とバックアップの画面は store、コマンドフィルターの画面は logfilter、会議と共有のメモリの画面は meeting、盤のホームは home、マイグレーションが止まったときのページは halt、ガイド（docs/guide/images/）の画像は guide。例: just shots normal、just shots web-fold,repos、just shots --jobs 4 wide
# 場面の名前の一覧は just shots --list で出る（撮らずに終える。名前を添えれば、それに合う名前だけ）。
shots *args:
    bun run panel
    node test/panel/shots.mjs {{args}}

# コンソールの画面を、スクリプトのない静的な HTML のモックアップとして docs/spec/mocks/ に書き出す（場面は test/panel/scenes.mjs の mockScenes。#632）。
# 場面ごとに 1 枚（狭い幅と広い幅の DOM。画面の幅で切り替わり、明暗は端末の設定のまま）と、一覧のページ（index.html）と、まとめたコンソールの CSS（console.css）を書く。
# 時刻は固定するので、中身が変わらなければ差分は出ない。書き出した後に file:// で開き直し、撮った画像（.shots/mock-<場面>-<幅>-<明暗>.png）と同じ見た目か、
# 外へ読みに行かないか、一覧からどの場面も開けるかを確かめる。場面の名前（前方一致。just shots と同じ）を渡せば、合う場面だけ（例: just mocks mock-log は mock-log・mock-log-question・mock-log-subagent）。
mocks *args:
    bun run panel
    node test/panel/shots.mjs --mocks {{args}}

# 管理盤の出来事の持ち方（手元に貯める、差分の取得、さかのぼり、連番の振り直し）と、ログの流れのスクロール（一番下を見せる、上に読み足す、見出しを畳む）と続けて起きた同じ出来事のまとめ方、一番下（最新）に戻るタブと札と、会話の行の読み方（初めの読み込み、変化の知らせ、読み足し）と、den からの変化の知らせ（SSE の /api/events。切れたときのつなぎ直し、合図の途切れ、隠れて見える、つながりの状態の見せ方）と、詳細のタイムライン（押した項目を真ん中にして開く、端で読み足す、閉じる、↗ のリンク、3 列の詳細の列の差し替えと新しい出来事についていく）と、イシューのタブの行のずらし方（作業中の行のマージ権、「進める」で一番上の作業中の枠へ入れる、「要検討」で一覧の下へ移し「検討」で人格に頼む）と作業中の枠（スクロールしても止まる、折りたたみを覚える）と、アドレスと戻る（詳細・ドロワー・人格の切り替えを戻る、アドレスを開き直す）と、版が変わったときの読み直しと、issue の本文を整える処理（リンクと画像の扱い）と、盤のホームで届いた項目をなめらかに出すこと（一番上にいるときだけ）を確かめる。先に JS をまとめる。
events-check:
    bun run panel
    node test/panel/events.mjs

# サービスの定義を変えたら、just build の後にホストで just service-install と systemctl --user restart den。
# 常駐（systemd のユーザサービス）。定義は PATH の den を起動し、~/.config/den/den.env を読む。先に just build。
service-install:
    dist/den service install

service-restart:
    systemctl --user restart den

# src/ か panel/ をマージして just build した後や、den.env を変えたときに打つ。マイグレーションが入る反映の前は、den.db のコピーを取っておく。
# 打つ前に、マージ権が「すべて」の人格がいないか（取り消される。「イシュー」のマージ権は残る）と、会議の途中でないか（止まる）を確かめる。
# 打った後に、den doctor でデーモンのバージョンが HEAD と同じかを確かめる。
# Unix ソケットから den 自身を再起動する。systemctl を使えないサンドボックスの中からも使える。
restart:
    curl -fsS -m 10 --unix-socket {{socket}} -X POST http://den/restart
    @echo

service-logs:
    journalctl --user -u den -n 50 --no-pager

# まっさらな状態からの入れ方（ガイドの「導入」docs/guide/getting-started.md）を、systemd の動くコンテナで上から流す。先に just build。
# den の実行ファイルとプラグインはイメージに写し込み、ホストのディレクトリはマウントしない。claude と gh は偽物（test/install）。
# systemd を PID 1 で動かすので、コンテナは --privileged で起こす。イメージとコンテナの名前は流すたびに替え、終わったら消す。
# dist/den が今の HEAD の den と違う（den の中身にかかわるファイルが変わった）か、plugin/ に commit していない変更があれば、流さずに止める。
install-test:
    #!/usr/bin/env bash
    set -euo pipefail
    built="$(dist/den --version | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p')"
    case "$built" in "" | *-dirty) echo "dist/den の版（${built:-読めない}）が commit から作ったものではありません。just build を打ってください" >&2; exit 1 ;; esac
    if ! git diff --quiet "$built" HEAD -- src rules prompts panel plugin package.json bun.lock tsconfig.json; then
        echo "dist/den（$built）は HEAD の den と違います。just build を打ってください" >&2; exit 1
    fi
    if ! git diff --quiet HEAD -- plugin || [ -n "$(git ls-files --others --exclude-standard plugin)" ]; then
        echo "plugin/ に commit していない変更があります" >&2; exit 1
    fi
    name="den-install-test-$(date +%s)-$$"
    trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker rmi "$name" >/dev/null 2>&1 || true' EXIT
    tar -c dist/den plugin test/install | docker build -q -t "$name" --build-arg PLUGIN_SHA="$(git rev-parse HEAD)" -f test/install/Dockerfile - >/dev/null
    docker run -d --name "$name" --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock "$name" >/dev/null
    docker exec "$name" /opt/den-test/check.sh
