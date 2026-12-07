# 導入

den を開発機に入れて、スマートフォンからコンソールを開けるようにするまでの手順です。上から順に進めれば、30 分ほどで人格が動き始めます。

## 前に要るもの

| もの | 使いどころ |
| --- | --- |
| Linux の開発機（Ubuntu など） | den が常駐します。systemd のユーザサービスとして動きます |
| Claude Code（`claude`） | 人格の中身です。先にサインインしておきます |
| GitHub CLI（`gh`） | issue と PR を読み書きします。先に `gh auth login` を済ませておきます |
| Tailscale | スマートフォンからコンソールを開く道です。開発機とスマートフォンの両方に入れて、同じアカウントでログインしておきます |

## 1. den を入れる

den のバイナリを [Releases](https://github.com/cognitom/den/releases) から落として、`~/.local/bin/den` に置きます。`~/.local/bin` は PATH に入れておきます。

```sh
install -D -m 755 <落としたバイナリ> ~/.local/bin/den
```

続けて、設定の置き場を作り、コンソールのログインを用意します。

```sh
den init
den setup-auth
```

`den setup-auth` は、ログインのパスワードと TOTP（認証アプリのワンタイムコード）を作ります。表示された秘密鍵を、スマートフォンの認証アプリに登録してください。

## 2. コンソールの URL を開く

コンソールの URL は、開発機の Tailscale の `tailscale serve` で、Tailscale の中（tailnet）だけに出します。

開発機の Tailscale にログインした状態で、次の 4 行を打ちます。

```sh
sudo tailscale set --operator=$USER
tailscale serve --bg --https=7443 http://127.0.0.1:$(den web-port)
den service install
loginctl enable-linger $USER
```

- 1 行目で、自分のユーザのまま `tailscale serve` を打てるようにします。
- 2 行目で、コンソールの URL を出します。一度打てば、開発機を起動し直しても残ります。
- 3 行目で、den を起動します。
- 4 行目で、ログアウトした後も den が動き続けるようにします。

URL のホスト名は、den が開発機の Tailscale の名前（例: `<マシン名>.<tailnet>.ts.net`）から読みます。別の名前にするときは、`~/.config/den/den.env` に `DEN_WEB_HOST` を書きます。

## 3. リポジトリを足す

人格にしたいリポジトリを足します。`~/projects` の下をまとめて足すなら、こう打ちます。

```sh
den repos scan ~/projects
```

1 つずつ足すなら `den repos add <owner/repo> <ディレクトリ>` です。あとからコンソールの「設定」の「リポジトリと担当」でも足せます。

## 4. プラグインを入れる

人格が den とやりとりするためのプラグインを、Claude Code に入れます。

```sh
claude plugin marketplace add cognitom/den
claude plugin install den@den
```

## 5. `den doctor` で確かめる

```sh
den doctor
```

den の環境をまとめて確かめます。すべての行が ok になれば準備は完了です。要対応の行があれば、添えられた直し方のとおりに直して、もう一度打ちます。

## 6. スマートフォンで開く

スマートフォンの Tailscale をオンにして、ブラウザで `https://<開発機の Tailscale の名前>:7443/` を開きます（`DEN_WEB_HOST` を書いたならそのホスト）。パスワードと認証アプリのコードでログインすると、コンソールが開きます。

左上の ☰ から人格を選び、名前の横の ⌄ から「オンにする」を押せば、人格が動き始めます。画面の見方は[はじめに](tour.md)へ。

> **メモ:** ホーム画面に追加しておくと、アプリのように開けて便利です。
