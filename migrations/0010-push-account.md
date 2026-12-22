# 0010-push-account

den.db の表 `push_subscriptions` で、連絡（`notice`）をオンにしている購読に、アカウント（`account`）を足す（#1409）。

## 何を移すか

- 前の den には、ブラウザ通知の種類に「アカウント」がなく、Claude のサインインの期限は連絡で知らせていた。今の den はアカウントの種類で知らせるので、そのままだと前から購読しているブラウザにサインインの期限の通知が届かない。
- 状態のディレクトリ（`~/.local/state/den/`、`DEN_STATE_DIR`）の `den.db` の表 `push_subscriptions` で、列 `kinds`（種類の JSON の配列）に `"notice"` があり `"account"` がない行の末尾に `"account"` を足す。連絡をオフにしている行と、`account` のある行は替えない。
- `den.db` か表 `push_subscriptions` がなければ何もしない（den が起動したときに今の形で作る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、`sqlite3` で `den.db` を開く。

```sh
sqlite3 ~/.local/state/den/den.db
```

```sql
UPDATE push_subscriptions SET kinds = json_insert(kinds, '$[#]', 'account')
WHERE EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'notice')
  AND NOT EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'account');
```

表 `push_subscriptions` がなければ（`no such table`）、何もしなくてよい。

## 済んだことの確かめ方

```sql
SELECT count(*) FROM push_subscriptions
WHERE EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'notice')
  AND NOT EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'account');
```

0 を返せば済んでいる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0010-push-account", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
