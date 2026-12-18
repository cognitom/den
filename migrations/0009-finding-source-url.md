# 0009-finding-source-url

den.db の表 `review_findings` に、GitHub のレビューから取り込んだ指摘の元の URL の列 `source_url` を足す（#1235）。同じレビューを 2 度取り込まないために、この URL で見分ける。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `review_findings` に、列 `source_url`（TEXT、NULL を許す）を足す。前からある行は GitHub から取り込んだ指摘ではないので、`NULL` になる。
- 列の索引（`review_findings_source_url`）は、den が起動したときに作る。
- `den.db` か表 `review_findings` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

列がまだなければ足す（あれば `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(review_findings);
ALTER TABLE review_findings ADD COLUMN source_url TEXT;
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('review_findings') WHERE name = 'source_url';
```

1 行を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0009-finding-source-url", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
