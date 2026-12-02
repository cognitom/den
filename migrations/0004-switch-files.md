# 0004-switch-files

項目ごとのオン・オフを持つ 3 つのファイルを、同じ形と名前にそろえる（#841）。

## 何を移すか

- 前の den は、次の 3 つのファイルでオン・オフを持っていた。今の den は、設定のディレクトリ（`~/.config/den/`、`DEN_CONFIG_DIR`）の直下の新しい名前のファイルだけを読む。移さないと、前の OFF が効かなくなる。

| 前 | 前の形 | 後 |
| --- | --- | --- |
| `filter.off` | 1 行に標準フィルターの `:id` を 1 つ（頭の `:` はあってもなくてもよい） | `command.switch` |
| `memory/_shared/shared.off` | 1 行に共有のメモリの項目の名前を 1 つ | `memory.switch` |
| `log.filter` | 1 行に `on <名前>` か `off <名前>` | `log.switch` |

- 新しい形は 3 つとも、1 行に `on <名前>` か `off <名前>`。`#` から後ろと空の行は読まない。同じ名前が 2 行あれば後の行を使う。
- `filter.off` と `shared.off` のコメントと空の行を除く行は `off <名前>` にする（`filter.off` は頭の `:` を外す）。コメントの行と空の行はそのまま残す。`log.filter` は内容を替えずに名前だけ替える。
- 新しいファイルが既にあり読めれば、新しい方を正として、前のファイルを消すだけにする。前のファイルがなければ何もしない。
- 前のファイルを読めない、新しいファイルを書けないか読めない、前のファイルを消せないとき（ディレクトリ、権限がない）は、ログに出して前のファイルを残す（den の起動は止めず、この手順は済みと記録する。残ったファイルは、原因を直してから下の手順で手で移すか消す）。
- 設定の git へのコミットと push はしない（den がいつもの見回りで送る）。

## 手で移す手順

den を止めてから（`systemctl --user stop den`）、設定のディレクトリで次を行う。

```sh
cd ~/.config/den
```

1. `filter.off` があり、`command.switch` がなければ、`filter.off` のコメントと空の行を除く行を `off <:を外した id>` にした内容で `command.switch` を作る（権限は `0600`）。
2. `memory/_shared/shared.off` があり、`memory.switch` がなければ、コメントと空の行を除く行を `off <名前>` にした内容で `memory.switch` を作る（権限は `0600`）。
3. `log.filter` があり、`log.switch` がなければ、`mv log.filter log.switch` で名前を替える。
4. 前のファイル（`filter.off`・`memory/_shared/shared.off`・`log.filter`）が残っていれば消す。

## 済んだことの確かめ方

```sh
ls ~/.config/den/filter.off ~/.config/den/memory/_shared/shared.off ~/.config/den/log.filter
```

3 つとも `No such file or directory` なら済んでいる。前に OFF にしていたものが、コンソールのコマンドフィルター・ログフィルター・共有のメモリの画面で OFF のままかも確かめる。

## 済んだことを記録する

[README](README.md) の「済んだことを記録する」に従う。手で移したときは、`migrations.json` の `runs` の末尾に `{"id": "0004-switch-files", "at": <今の時刻のミリ秒>, "result": "ok"}` を足してから、den を起動し直す（`systemctl --user restart den`）。
