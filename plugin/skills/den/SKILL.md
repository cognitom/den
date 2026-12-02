---
name: den
description: 自分の人格のコンソールのリンクを返す。/den:den で呼ばれたときだけ使う。
disable-model-invocation: true
allowed-tools:
  - Bash(python3 ${CLAUDE_PLUGIN_ROOT}/scripts/skill.py den)
---

次の手順だけを実行する。

1. 次を実行する。出てきた 1 行（`<絵文字> [<名前> コンソール](<リンク>)`、「この den にはコンソールの URL がありません」、または失敗した理由）だけを、そのまま返す。

```bash
python3 ${CLAUDE_PLUGIN_ROOT}/scripts/skill.py den
```

🛟 サポート（den から「サポートの den のコマンドは `<den の実行ファイル>` で打ってください」と伝えられたセッション）だけは、スクリプトを使わずに、伝えられた den の実行ファイルで `<den> whoami` を実行し、出てきた JSON の `id`・`emoji`・`display_name`・`role`・`web_origin` から、次の 1 行だけを返す。タイトルは、メインは `<display_name> コンソール`、担当は `<display_name>/<role> コンソール`。`web_origin` が null なら「この den にはコンソールの URL がありません」とだけ返す。

```
<emoji> [<タイトル>](<web_origin>/p/<id>)
```
