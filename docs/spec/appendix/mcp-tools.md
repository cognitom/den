# 付録: ツール

den のツールの一覧。ルールは仕様（[インターフェース](../interface.md) の「ツール」）に、マークは仕様（[`spec/README.md`](../README.md)）の「ツールのマーク」に従う。`?` は省ける引数。

| ツール | 使う側 | 何をするか |
| --- | --- | --- |
| `accept_issue(repo, issue)` | 🖥️ | 「外から」の issue を受け入れて Ready にする。 |
| `add_repo(repo, dir)` | 🖥️ 🛟 | リポジトリを `repos.json` に足し、なければ clone する。 |
| `advance_issue(repo, issue, persona)` | 🖥️ | issue を人格のキューの末尾に入れてオーナーにし、連絡係で伝える。 |
| `answer_question(id, choice)` | 🖥️ | 質問に選択肢で答え、連絡係で人格に配信する。 |
| `ask_nap(id)` | 🖥️ | オンラインの人格に、連絡係でひと眠りを頼む。 |
| `ask_nap_all()` | 🖥️ | 全人格にひと眠りを頼む。オフの人格の分は取っておき、次にオンにしたときに頼む。 |
| `ask_question(id, text, kind?, choices?, recommend?, question?)` | 💬 | 利用者への質問・承認・連絡を登録するか、答えを待つ自分の質問を聞き直す。 |
| `clone_repo(name)` | 🖥️ 🛟 | 載っているリポジトリの clone 先がなければ clone する。 |
| `connect_backup(repo, visibility?)` | 🖥️ | 設定のリモートを GitHub のリポジトリに設定し（なければ作成する）、push を試す。 |
| `delete_shared_memory(name)` | 🖥️ | 共有のメモリの 1 項目を消す。 |
| `disconnect_backup` | 🖥️ | 設定のリモートを削除する。 |
| `dismiss_question(id)` | 🖥️ | 答えを待つ質問を取り下げ、連絡係で人格に配信する。 |
| `edit_repo(name, emoji?, display_name?, group?, merge_branches?)` | 🖥️ 🛟 | リポジトリの絵文字・表示名・グループ・マージを許すブランチ（🖥️ だけ）を書き換える。 |
| `explain_command(persona, seq)` | 🖥️ | 人格が打った Bash のコマンドの解説を、連絡係でサポートに頼む。 |
| `finish_meeting(id, added, restored, removed)` | 💬 | 議長のサポートが会議を終え、結果を書く。 |
| `flag_digest(message, flagged)` | 🖥️ | メッセージの要約にフラグを付ける・解除する。 |
| `get_backup` | 🖥️ | 設定のリモートと、push の状態を返す。 |
| `get_custom_filter` | 🖥️ | カスタムフィルターのフィルター定義と、ビルドの状態を返す。 |
| `get_issue(repo, issue)` | 🖥️ | issue を 1 件、本文まで GitHub から取得して返す。 |
| `get_meeting` | 🖥️ | 会議の頻度と状態と、前の会議の結果を返す。 |
| `get_persona(id, limit?, after?, before?, until_at?, oldest_first?, at_order?, events_only?, sessions_limit?)` | 💬 🖥️ | 1 人格の詳細と記録と前のセッションを返す。 |
| `get_push(endpoint?)` | 🖥️ | Web Push の公開鍵と、ブラウザの購読が通知する種類を返す。 |
| `get_report(name)` | 🖥️ | 速報か日次のまとめの 1 本の md を返す。 |
| `get_shared_memory(name)` | 🖥️ | 共有のメモリの 1 項目の内容を返す。 |
| `list_filters` | 🖥️ | 標準フィルターのフィルター定義と、OFF にしたルールを返す。 |
| `list_findings(repo, issue, pr?)` | 💬 🖥️ | issue のレビューの指摘を回ごとに返す。 |
| `list_flagged_digests` | 💬 🖥️ | フラグを付けたメッセージの要約を、作り直す前と後の要約と返す。 |
| `list_log_filter` | 🖥️ | ログフィルターの一覧を返す。 |
| `list_my_questions(id)` | 💬 | 答えを待つ自分の質問を返す。 |
| `list_personas` | 💬 🖥️ | 全人格とデーモンの状態を返す。 |
| `list_questions(repo?)` | 🖥️ | 人格ごとの質問を、答え済み・取り下げも含めて返す。 |
| `list_reports(month?, before?, limit?)` | 🖥️ | 速報と日次のまとめを、新しい日から日ごとに返す。 |
| `list_repos` | 🖥️ 🛟 | `repos.json` のリポジトリを、clone 先があるかを添えて返す。 |
| `list_shared_memory` | 🖥️ | 共有のメモリの項目の一覧を返す。 |
| `list_timeline(before?, limit?)` | 🖥️ | コンソールのホームのタイムラインの記録を、新しい順に返す。 |
| `list_work(repo, closed_limit?, closed_before?, closed_before_number?)` | 🖥️ | リポジトリの open な issue と PR、人格ごとのキュー、閉じた PR を返す。 |
| `list_working_issues` | 🖥️ | コンソールのホームの、対応中と最近クローズした issue と PR を返す。 |
| `open_meeting` | 🖥️ | 会議をすぐ開く。 |
| `open_small_meeting(id, participants, item, topic)` | 💬 | サポートが、関わる人格だけを呼ぶ小さな会議を開き、共有のメモリの 1 項目を直す。 |
| `preview_scan(dir?)` | 🖥️ 🛟 | ディレクトリの下のリポジトリを、登録せずに探して返す。 |
| `propose_core_rule(id, name, title, description, type, text, from_repo?, from_persona?)` | 💬 | 議長のサポートが、コアルールの項目の直しの案を出し、利用者の承認を待つ。 |
| `queue_issue(id, issue, position?)` | 💬 | issue を人格のキューに入れる・並べ替える・移す。 |
| `record_answer(id, question, text, choice?)` | 💬 | チャットで答えをもらった質問を、答えの要約を付けて答え済みにする。 |
| `record_findings(repo, issue, findings, round?, pr?)` | 💬 | issue のレビューの指摘を 1 つの回として記録する。 |
| `record_slip(id, text)` | 💬 | 自分の失敗か頼まれていない操作を、短い文で自分の記録に残す。 |
| `remove_memory(id, path, moved?)` | 💬 | 議長のサポートが、会議でメモリの項目のファイルを消す。 |
| `remove_push(endpoint)` | 🖥️ | ブラウザの通知の購読を外す。 |
| `request_review(repo, issue)` | 🖥️ | 「要検討」の issue の検討を、連絡係で人格に頼む。 |
| `retire(id)` | 💬 🖥️ | オフラインの担当を人格の一覧から削除する（おいとま）。 |
| `save_custom_filter(text)` | 🖥️ | カスタムフィルターのフィルター定義を書き、ビルドし直す。 |
| `save_diary(id, session, text, split?)` | 💬 | 日記を保存する。 |
| `set_backup_sync(sync)` | 🖥️ | 設定の push を、リモートを残したまま一時停止する・再開する。 |
| `set_filter_off(id, off)` | 🖥️ | 標準フィルターのルールを OFF・ON にする。 |
| `set_finding(repo, finding, state, reason?, split_to?)` | 💬 | 指摘の状態を替える。 |
| `set_later(repo, issue, later)` | 💬 🖥️ | issue に「要検討」を付ける・解除する。 |
| `set_log_filter(name, choice)` | 🖥️ | ログフィルターの 1 つの名前を、表示する・しない・既定にする。 |
| `set_meeting_frequency(frequency)` | 🖥️ | 会議の頻度を替える。 |
| `set_merge(id, mode?, issues?, add_issue?, remove_issue?)` | 🖥️ | 人格のマージ権を付ける・取り消す。 |
| `set_model(id, model)` | 🖥️ | 人格のモデルを替える。 |
| `set_push(subscription, kinds)` | 🖥️ | ブラウザの通知の購読を登録し、通知する種類を置き換える。 |
| `set_shared_memory_core(name, core)` | 🖥️ | 共有のメモリの 1 項目を、コアルールに入れる・外す。 |
| `set_active(id, issue, active)` | 💬 | オーナーの人格が issue を対応中にする・対応中を解除する。 |
| `step_memory_capacity(delta)` | 🖥️ | メモリの容量を 1 つ増やす・減らす。 |
| `split(repo, name, from?, group?)` | 💬 🖥️ | 担当を増やす。 |
| `turn_off(id)` | 💬 🖥️ | 人格をオフにし、自動復帰の対象にしない。 |
| `turn_on(id)` | 💬 🖥️ | 人格をオンにし、自動復帰の対象に戻す。 |
| `unqueue_issue(id, issue)` | 💬 | issue を人格のキューから削除し、オーナーをやめる。 |
| `withdraw_question(id, question, reason)` | 💬 | 自分の質問を理由を付けて取り下げる。 |
| `write_shared_memory(id, name, title, description, type, text, from_repo?, from_persona?)` | 💬 | 議長のサポートが、会議で共有のメモリの項目を書く。 |
