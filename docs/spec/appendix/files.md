# 付録: ファイル

den が読み書きするファイル。ルール（いつ書くか、何本残すか、権限）は仕様のそれぞれの節に従う。状態のディレクトリは `DEN_STATE_DIR`、設定のディレクトリは `DEN_CONFIG_DIR` で変えられる。

## den のリポジトリの中

| パス | 内容 |
| --- | --- |
| `prompts/<名前>.md` | 人格向けのプロンプト（下の「人格向けのプロンプト」） |
| `rules/filter.md` | 標準フィルターの元になるフィルター定義 |
| `rules/filter.toml` | 標準フィルター |
| `rules/filter.judge.jsonl` | 標準フィルターを作ったときの判定の理由（最後の `den filter build` の分。git には入れない） |
| `rules/convert.md`・`rules/judge.md` | `den filter build` がフィルターのルールを作らせる・比べさせるプロンプト |
| `migrations/<番号>-<名前>.ts`・`.md` | マイグレーションのスクリプトと手順書。書き方は `migrations/README.md` |
| `.env` | 開発中の環境の値。開発中だけ読み、`den doctor` が `den.env` と食い違う値を知らせる |

### 人格向けのプロンプト

| プロンプト | ファイル | プレースホルダー |
| --- | --- | --- |
| 人格すべての指示（MCP のエンドポイントの `instructions`） | `prompts/instructions.md` | なし |
| サポートの起動の指示の先頭の段落 | `prompts/support-start.md` | `{{den}}`: サポートに実行させる den。`{{skill}}`: サポートのスキル（`den:support`） |
| サポートへのスキルの使い方の注意（起動の指示とひと眠りの指示に足す） | `prompts/support-notes.md` | `{{den}}`・`{{skill}}`: 上と同じ |
| サポートをひと眠りで起こすときの指示の先頭の段落 | `prompts/support-wake.md` | `{{diary}}`・`{{previousUrl}}`: `oyasumi.md` と同じ。`{{den}}`・`{{skill}}`: 上と同じ |
| サポートを新しく起動するときのあいさつ | `prompts/support-hello.md` | なし |
| サポートをひと眠りで起こすときのあいさつ | `prompts/support-morning.md` | なし |
| ひと眠りから起こすときの指示 | `prompts/oyasumi.md` | `{{diary}}`: 眠る前の日記のファイル。`{{previousUrl}}`: 前のセッションの URL |
| ひと眠りの通知（自動のひと眠り） | `prompts/nap.md` | なし |
| 引き継ぎ元に日記を頼むお知らせ | `prompts/split-ask.md` | `{{name}}`: 増やす担当の名前。`{{key}}`: 受け取りキー（増やす担当の id） |
| 引き継ぎ元の日記から始める担当への最初の指示 | `prompts/split.md` | `{{name}}`: 担当の名前。`{{from}}`: 引き継ぎ元のセッションの名前。`{{diary}}`: 日記の絶対パス |
| 会議の参加者への提出の依頼 | `prompts/meeting-ask.md` | `{{chair}}`: 議長（サポート）のセッションの名前 |
| サポートへの会議の依頼 | `prompts/meeting-chair.md` | `{{skill}}`: 会議のスキル（`den:meeting`）。`{{participants}}`: 参加者の名前と id（いなければ値なし）。`{{since}}`: 前に開いた日時。`{{alone}}`: 参加者がいないときだけ空の値。`{{capacity}}`・`{{on}}`: メモリの容量と、今のオンの共有の項目の数（読めなければ値なし） |
| 連絡係への指示 | `prompts/liaison.md` | `{{script}}`: 待機スクリプトのファイル。`{{chirps}}`: さえずりの候補 |
| 連絡係を起動するときの最初のプロンプト | `prompts/liaison-hello.md` | なし |

## 状態のディレクトリ `~/.local/state/den/`

| パス | 内容 |
| --- | --- |
| `den.sock` | Unix ソケット。`DEN_SOCKET` で変えられる |
| `den.db` | den の記録と状態（WAL）。テーブルは [`db.md`](db.md) |
| `personas.json` | 人格の一覧。人格ごとの状態（セッション、担当名、グループ、手でオフにしたか、引き継ぎ元、ひと眠りと会議のフラグなど） |
| `peers.json` | 保存した送り主の名前とアドレスの対応 |
| `meeting.json` | 会議の頻度と状態、会議中の参加者とオンにした人格、メモリの容量 |
| `migrations.json` | 実行したマイグレーションと結果 |
| `auth.json` | コンソールのログインのパスワードのハッシュ、TOTP の秘密鍵と使ったコード、トークンの SHA-256 |
| `handoffs/<id>-<日時>.md` | 人格ごとの日時付きの日記。増やす担当に渡す日記も |
| `logs/<id>.log`・`logs/liaison.log` | 人格と連絡係のセッションのデバッグログ（`--debug-file`） |
| `support/settings.json` | サポートに `--settings` で渡す Claude Code の設定 |
| `liaison.json` | 連絡係のバックグラウンドセッション（`claude --bg` で起動したセッション）の ID、起動した日、起動したときのプロンプト・待機スクリプト・モデル・ツール・`--settings` で渡す Claude Code の設定の SHA-256、識別子 |
| `liaison/` | 連絡係を起動するディレクトリ |
| `liaison/notices.sh` | 連絡係の待機スクリプト |
| `liaison/notices-<識別子>.out` | 待機スクリプトがお知らせを書く一時ファイル |

## 設定のディレクトリ `~/.config/den/`

git の列は、設定の git に入れるか。

| パス | 内容 | git |
| --- | --- | --- |
| `den.env` | den serve が読む環境に固有の値（[インターフェース](../interface.md)の「HTTP サーバー」。変数の一覧は [`.env.example`](../../../.env.example)） | 入れない |
| `repos.json` | リポジトリの一覧。`DEN_REPOS` で変えられる | 入れる |
| `filter.md` | カスタムフィルターの元になるフィルター定義 | 入れる |
| `filter.toml` | カスタムフィルター | 入れる |
| `filter.judge.jsonl` | カスタムフィルターを作ったときの判定の理由（最後の `den filter build --user` の分） | 入れない |
| `command.switch` | 標準フィルターの `:id` ごとのオン・オフ（下の「オン・オフのファイル」） | 入れる |
| `memory.switch` | 共有のメモリの項目の名前ごとのオン・オフ | 入れる |
| `log.switch` | ログフィルターの、ツールとスキルの名前ごとの利用者の選択 | 入れる |
| `personas.json` | 人格の一覧のコピー。人格ごとに id、リポジトリ、担当名、グループ、引き継ぎ元、手でオフにしたか、セッション ID だけを持つ | 入れる |
| `handoffs/<id>.md` | 人格ごとの直近の日記 | 入れる |
| `memory/<短縮名>/` | リポジトリごとの人格のメモリ。`MEMORY.md` には共有のメモリの行も並べる | 入れる |
| `memory/_shared/` | 共有のメモリ。1 項目 1 ファイルの `<名前>.md` | 入れる |
| `memory/_support/` | サポートのメモリと、ひと眠りの日記の一時保存 `oyasumi-diary.md` | 入れる |
| `.gitignore` | 上の「入れる」のほかを除外する | 入れる |
| `.git/den-push.json` | GitHub への push のステータス | `.git` の中 |

### オン・オフのファイル

`*.switch` の 3 つは同じ形。1 行に `on <名前>` か `off <名前>`。書いていない名前は既定に従う。

## ほかの場所

| パス | 内容 |
| --- | --- |
| `~/.config/systemd/user/den.service` | den を常駐させるサービスの定義。`den service install` が書く |
| `<プロファイル>/.claude.json` | Claude Code の設定。den はリポジトリのディレクトリの trust を書く（既定は `~/.claude.json`。`DEN_CLAUDE_CONFIG` で変えられる） |
