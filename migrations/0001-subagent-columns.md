# 0001-subagent-columns

den.db の表 `events` に、サブエージェントの欄の 3 列と索引 `events_returned` を足す（#811）。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `events` に、次の列を足す。中身は null のまま（前からある出来事はサブエージェントの出来事ではない）。
  - `agent`（TEXT）: サブエージェントの id
  - `agent_name`（TEXT）: スキルの名前か種類
  - `agent_description`（TEXT）: 頼んだときの説明
- 索引 `events_returned`（要約のない、サブエージェントの結果の要約の出来事を引く）を作る。
- `den.db` か表 `events` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

まだない列だけを足す（ある列を足すと `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(events);
ALTER TABLE events ADD COLUMN agent TEXT;
ALTER TABLE events ADD COLUMN agent_name TEXT;
ALTER TABLE events ADD COLUMN agent_description TEXT;
CREATE INDEX IF NOT EXISTS events_returned ON events (at, seq) WHERE agent IS NOT NULL AND body IS NOT NULL AND summary IS NULL;
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('events') WHERE name IN ('agent', 'agent_name', 'agent_description');
SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'events_returned';
```

1 つ目が 3 行、2 つ目が 1 行を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0001-subagent-columns", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
