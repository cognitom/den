# 0008-round-recorder

den.db の表 `review_rounds` に、回を記録した人格と、その記録をトランスクリプトに書いた時刻の列 `recorded_by`・`recorded_at` を足す（#1234）。スキルの回の引数（段階とオプション）を、その人格のレビューのスキルの呼び出しの記録から引くのに使う。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `review_rounds` に、列 `recorded_by`（TEXT、NULL を許す）と `recorded_at`（INTEGER、NULL を許す）を足す。前からある回は記録した人格が分からないので、どちらも `NULL` になる（引数は付かない）。
- `den.db` か表 `review_rounds` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

列がまだなければ足す（あれば `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(review_rounds);
ALTER TABLE review_rounds ADD COLUMN recorded_by TEXT;
ALTER TABLE review_rounds ADD COLUMN recorded_at INTEGER;
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('review_rounds') WHERE name IN ('recorded_by', 'recorded_at');
```

2 行を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0008-round-recorder", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
