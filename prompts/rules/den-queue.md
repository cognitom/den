---
title: issue の段階とキュー
description: 「要検討」を付け外しするとき、ほかの人格がオーナーの issue を受け持つとき、issue を立てずに PR だけで進めるとき、issue を作成するとき、ほかの issue が閉じるのを待つときに読む
---

- 「要検討」は、利用者に言われたときに `set_later` で付け、利用者が Ready にすると言ったら解除する。自分の判断では解除しない。
- オーナーと順番は人格どうしで相談して決める。ほかの人格がオーナーの issue は、`queue_issue` で移してもらってから対応中にする。
- issue を立てずに PR だけで進めるときは、動かし始めた時点でドラフトの PR を作成し（`gh pr create --draft`）、その PR の番号で対応中にする。
- issue のタイトルは文字どおりに書く（変数やコマンド置換を入れると「外から」になる）。
- 「#n が閉じたら取りかかる」issue は、覚えておかずに GitHub の依存関係（Blocked by）で止める: `gh api -X POST repos/<owner>/<repo>/issues/<待つ issue>/dependencies/blocked_by -F issue_id=<#n の id>`（id は `gh api repos/<owner>/<repo>/issues/<n> --jq .id`）。止めている issue がすべて閉じたら、den が連絡係で知らせる。
