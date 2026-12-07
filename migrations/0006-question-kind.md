# 0006-question-kind

den.db の表 `persona_questions` に、種類の列 `kind` を足す（#1069）。

## 何を移すか

- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `persona_questions` に、列 `kind`（TEXT、NOT NULL、既定値 `'question'`）を足す。値は `question`（質問）・`approval`（承認）・`notice`（連絡）。前からある行は質問なので、既定値の `question` になる。
- `den.db` か表 `persona_questions` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

列 `kind` がまだなければ足す（あれば `duplicate column name` で失敗するので、その文は飛ばす）。

```sql
PRAGMA table_info(persona_questions);
ALTER TABLE persona_questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'question';
```

## 済んだことの確かめ方

```sql
SELECT name FROM pragma_table_info('persona_questions') WHERE name = 'kind';
SELECT count(*) FROM persona_questions WHERE kind IS NULL;
```

1 つ目が 1 行を返し、2 つ目が 0 なら済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0006-question-kind", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
