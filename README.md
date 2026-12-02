# den

リポジトリに専任エージェントを置いて小さなチームとして働いてもらう。den は、そのチームの詰め所です。担当エージェントは、困ったら互いに相談しつつ、イシューを解決していきます。こちらはスマートフォンか PC で様子を見て、issue を渡し、マージを指示します。使い慣れたClaudeの公式アプリの横に置いて使ってください。

- **どこからでも:** スマートフォンでも PC でも、同じコンソールで
- **見渡す:** 全エージェントの動きを一画面で
- **記録する:** エージェントの行動を、必要な粒度で記録
- **散らからない:** 繰り返される質問や指摘はコンソールに
- **途切れない:** 文脈(日記)を引き継ぐエージェント

![左は Claude のチャット、右は den コンソール。チャットで見えにくいツールやコマンドは、ログフィルターを通して記録として拾う。チャットに埋もれる会話・指摘・質問は、要約・指摘の一覧・質問のカードとして外に出す](docs/guide/images/fig-chat.png)

Claudeとのチャットに溜まる定型文、繰り返される同じ質問、読みきれないレビューの指摘、これらの一端は構造化されないチャットというUIにあります。denは、見逃されるログを見えるようにし、あふれるチャットを整理するコンソールです。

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
