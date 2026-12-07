# 0005-part-columns

den.db の表 `events` に、コマンドのうち記録を検出した部分の範囲の 2 列を足す（#1064）。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `events` に、次の列を足す。中身は null のまま（前からある記録は範囲を持たない）。
  - `part_from`（INTEGER）: 範囲の始め
  - `part_to`（INTEGER）: 範囲の終わり
- `den.db` か表 `events` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

まだない列だけを足す（ある列を足すと `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(events);
ALTER TABLE events ADD COLUMN part_from INTEGER;
ALTER TABLE events ADD COLUMN part_to INTEGER;
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('events') WHERE name IN ('part_from', 'part_to');
```

2 行を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0005-part-columns", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
