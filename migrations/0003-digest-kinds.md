# 0003-digest-kinds

den.db の表 `talk_digests` で、メッセージの分類（`act`・`doer`）の日本語の値を英単語に移す（#870）。

## 何を移すか

- 前の den は、メッセージの要約に付ける分類の値を日本語（`依頼`・`知らせ`・`自分` など）で持っていた。今の den は英単語の値だけを読み、画面にはラベルを出す。そのままだと、前からある要約の分類が画面に出ず、要約を作るときの履歴にも添わない。
- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `talk_digests` で、次のとおり値を替える。英単語の値と null の行は替えない。

| 列 | 前の値 → 今の値 |
| --- | --- |
| `act` | `依頼` → `request`、`報告` → `report`、`質問` → `question`、`返事` → `reply`、`知らせ` → `notice`、`相談` → `consult` |
| `doer` | `自分` → `self`、`相手` → `peer`、`両方` → `both`、`なし` → `none` |

- `den.db` か表 `talk_digests` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

```sql
UPDATE talk_digests SET act = CASE act WHEN '依頼' THEN 'request' WHEN '報告' THEN 'report' WHEN '質問' THEN 'question' WHEN '返事' THEN 'reply' WHEN '知らせ' THEN 'notice' WHEN '相談' THEN 'consult' ELSE act END;
UPDATE talk_digests SET doer = CASE doer WHEN '自分' THEN 'self' WHEN '相手' THEN 'peer' WHEN '両方' THEN 'both' WHEN 'なし' THEN 'none' ELSE doer END;
```

表 `talk_digests` がなければ（`no such table`）、何もしなくてよい。

## 済んだことの確かめ方

```sql
SELECT count(*) FROM talk_digests WHERE act IN ('依頼', '報告', '質問', '返事', '知らせ', '相談') OR doer IN ('自分', '相手', '両方', 'なし');
```

0 を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0003-digest-kinds", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
