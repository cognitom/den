# 付録: den のコマンド

`den` のコマンドと、呼ぶ Unix ソケットの API。ルールは仕様（[インターフェース](../interface.md) の「CLI」）に従う。

| コマンド | API | 機能 |
| --- | --- | --- |
| `den --version` | なし | バージョンを表示する（仕様の「バージョン」） |
| `den init [--sync <owner/repo> [--clone]]` | なし | 設定のディレクトリを用意する。`den serve` の前に実行する。`--sync` は GitHub にバックアップした設定を取り込み、`--clone` はローカルにないリポジトリも clone する（仕様の「設定とバックアップ」） |
| `den serve` | なし | デーモンを起動する。常駐のサービスが実行する（仕様の「常駐」） |
| `den setup-auth [--force]` | なし | コンソールのログインのパスワードと TOTP の秘密鍵を作り、1 回だけ表示する。`--force` は作り直す（仕様の「認証」） |
| `den hook merge-check < フックの JSON` | `POST /merge-check` | プラグインの `PreToolUse` のフック用。`gh pr merge` を den に判定させる（仕様の「マージ権」） |
| `den hook work-refresh < フックの JSON` | `POST /work-refresh` | プラグインの `PostToolUse` のフック用。issue や PR を変えうるコマンドの後に、den に再取得を頼む（仕様の「イシューとは」） |
| `den mcp` | `POST /mcp` | 標準入出力の MCP を den にプロキシする。プラグインの MCP サーバーとして動く（仕様の「MCP」） |
| `den doctor [--json]` | なし | den の環境をまとめてチェックする（仕様の「環境の確かめ」） |
| `den service install` | なし | 常駐のサービスの定義を書いて有効にする（仕様の「常駐」） |
| `den filter [--check]` | なし | コマンドフィルターのルールの一覧を出力する。`--check` はフィルター定義の例をルールで検証する（仕様の「コマンドフィルター」） |
| `den filter build [--user] [--all] [--rounds <n>]` | なし | フィルター定義からルールのファイルを Claude に作らせる。`--user` はカスタムフィルター、`--all` は差分でなく全体をビルドし直す、`--rounds` は作らせる回数（仕様の「コマンドフィルター」） |
| `den web-port` | なし | HTTP サーバーのポートを表示する（仕様の「HTTP サーバー」） |
| `den parse < トランスクリプト` | なし | 標準入力のトランスクリプトを den の見回りと同じ解析でパースし、`{items, skipped, compactions}` の JSON を出力する。`items` は検出したもの、`skipped` はタイムアウトした・飛ばした行、`compactions` は圧縮の区切りの数 |
| `den list` | `GET /personas` | 全人格とデーモンの状態を表示する |
| `den whoami` | `GET /personas` | 今のセッションの人格を表示する |
| `den get <id>` | `GET /personas/<id>` | 1 人格の詳細を表示する |
| `den turn_on <id>` | `POST /personas/<id>/turn_on` | 人格をオンにする |
| `den turn_off <id>` | `POST /personas/<id>/turn_off` | 人格をオフにする |
| `den retire <id>` | `POST /personas/<id>/retire` | 担当をおいとまさせる |
| `den split <repo> <name> [--from <id>] [--group <group>]` | `POST /personas/<repo>/split` | 担当を増やす。`--from` は引き継ぎ元の人格、`--group` はプロファイル |
| `den diary <id> < 日記.md` | `POST /personas/<id>/diary`（リクエストボディ `{text}`） | 標準入力の日記を保存する |
| `den oyasumi <id>` | `POST /personas/<id>/oyasumi`（リクエストボディなし） | ひと眠りさせる。保存した日記で再起動する |
| `den repos add <owner/repo> <ディレクトリ>` | `POST /repos` | リポジトリを 1 つ足す（仕様の「リポジトリとプロファイル」） |
| `den repos scan <ディレクトリ>` | `POST /repos/scan` | ディレクトリの下のリポジトリをまとめて足す（仕様の「リポジトリとプロファイル」） |
| `den backup` | `GET /backup` | 設定のバックアップの状態を表示する |
| `den backup connect <owner/repo> [--public]` | `POST /backup/connect`（リクエストボディ `{repo, visibility}`） | バックアップ先の GitHub のリポジトリを設定する。`visibility` は既定で `private`、`--public` で `public` |
| `den backup disconnect` | `POST /backup/disconnect` | バックアップ先を解除する。GitHub のリポジトリは消さない |
| `den backup pause`、`den backup resume` | `POST /backup/sync`（リクエストボディ `{sync}`） | GitHub への push を一時停止する・再開する。`pause` は `false`、`resume` は `true` |
