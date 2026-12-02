![ホーム。左に人格の一覧、その右に全員のタイムライン、さらに右に手を付けている issue の列が並ぶ](docs/guide/images/guide-home.png)

# den

Claude Code と併用するコンパニオンアプリ。

- **あの件は担当に聞け** - リポジトリの担当エージェント制
- **あふれないチャット** - 質問とレビュー指摘を、Claude のチャットから分離
- **「直して push したよ!」「ありがとう!」** - エージェントの裏方が見えるチャット履歴

den はエージェントのチームを作り、彼らとの**やりとりで疲弊しないため**の基盤です。常駐の開発サーバに一緒に入れておけば、CLI / MCP / PWA として使えます。あとはチームに指示を出して、マージを進めるだけ。

- エージェントの行動ログ
- エージェントのライフサイクル管理
- イシュー単位のマージ権設定
- 作業中のイシューが見渡せるコンソール
- スマートフォンでも、PC でも

## ガイド

- [はじめに](docs/guide/tour.md)
- [人格](docs/guide/personas.md) ― リポジトリごとのエージェント (Claude Code)
	- [記録](docs/guide/records.md) ― エージェントの活動と監視
	- [ひと眠りと日記](docs/guide/nap.md) ― 文脈を引き継ぐ
	- [メモリと会議](docs/guide/memory.md) ― 学びを持ち寄る
	- [サポートと連絡係](docs/guide/support.md) ― 裏方
- [issue の流れ](docs/guide/issues.md) ― レビューを可視化
	- [マージ権](docs/guide/merge.md) ― どこまで任せるか

----

- [導入](docs/guide/getting-started.md)
- [よくある質問](docs/guide/faq.md)

## 使い始める

必要なもの: Ubuntu などの Linux の開発機、Claude Code、GitHub CLI（`gh`）、Tailscale。

1. den を入れる（準備中）
2. `den repos scan ~/projects` で、人格にするリポジトリを足す
3. スマートフォンか PC でコンソールを開き、人格をオンにする

困ったら、まず `den doctor` を打ってみましょう。直し方まで教えてくれます。

※Tailscaleは、外部からアクセスする場合に必要。

## 自分で作る

自分用に合わせていくものなので、どうせなら最初から。お使いのAIエージェントに頼みます。[仕様書](https://github.com/cognitom/den/blob/main/docs/spec/README.md)は、再作成しやすい粗さにしてあります。

> `cognitom/den`の仕様書を読んで。これに近いものを私の開発スタイルに合わせて作って。
> https://github.com/cognitom/den/blob/main/docs/spec/README.md

## 開発者向け

ビルドと運用のレシピは [`Justfile`](Justfile)（`just --list`）にあります。

## ライセンス

仕様書（`docs/spec/`）も含めて、[MIT ライセンス](LICENSE)です。
