# 0007-finding-pre-existing

den.db の表 `review_findings` に、前からある不具合（その PR の変更より前からあるもの）の指摘かの列 `pre_existing` を足す（#1228）。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `review_findings` に、列 `pre_existing`（INTEGER、NOT NULL、既定値 `0`）を足す。値は `1`（前からある不具合の指摘）か `0`（そうでない）。前からある行は印を付けずに記録したものなので、既定値の `0` になる。
- `den.db` か表 `review_findings` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

列 `pre_existing` がまだなければ足す（あれば `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(review_findings);
ALTER TABLE review_findings ADD COLUMN pre_existing INTEGER NOT NULL DEFAULT 0;
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('review_findings') WHERE name = 'pre_existing';
SELECT count(*) FROM review_findings WHERE pre_existing IS NULL;
```

1 つ目が 1 行を返し、2 つ目が 0 なら済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0007-finding-pre-existing", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
