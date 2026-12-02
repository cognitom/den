# 0002-question-delivered

den.db の表 `persona_questions` で、前からある取り下げの行を、人格に届けたことにする（#822）。

## 何を移すか

- コンソールから取り下げた質問は、連絡係で人格に知らせるまで `delivered_at` を null にしておく。前の den は取り下げの行の `delivered_at` を埋めなかったので、そのままだと届けていない取り下げとみなし、人格に知らせ直してしまう。
- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `persona_questions` で、`state` が `withdrawn` で `delivered_at` が null の行の `delivered_at` を、その行の `updated_at` で埋める。
- `den.db` か表 `persona_questions` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

```sql
UPDATE persona_questions SET delivered_at = updated_at WHERE state = 'withdrawn' AND delivered_at IS NULL;
```

表 `persona_questions` がなければ（`no such table`）、何もしなくてよい。

## 済んだことの確かめ方

```sql
SELECT count(*) FROM persona_questions WHERE state = 'withdrawn' AND delivered_at IS NULL;
```

0 を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0002-question-delivered", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
