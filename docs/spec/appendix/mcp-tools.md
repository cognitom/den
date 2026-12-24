# 付録: ツール

den のツールの一覧。ルールは仕様（[インターフェース](../interface.md) の「ツール」）に、マークは仕様（[`spec/README.md`](../README.md)）の「ツールのマーク」に従う。`?` は省ける引数。

| ツール | 使う側 | 何をするか |
| --- | --- | --- |
| `accept_finding(repo, finding)` | 🖥️ | 見送りの指摘を採用に替え、連絡係で記録した人格に配信する。 |
| `accept_issue(repo, issue)` | 🖥️ | 「外から」の issue を受け入れて Ready にする。 |
| `add_repo(repo, dir)` | 🖥️ 🛟 | リポジトリを `repos.json` に足し、なければ clone する。 |
| `advance_issue(repo, issue, persona)` | 🖥️ | issue か PR を人格のキューの末尾に入れてオーナーにし、連絡係で伝える。 |
| `answer_question(id, choice)` | 🖥️ | 質問に選択肢で答え、連絡係で人格に配信する。 |
| `ask_nap(id)` | 🖥️ | オンラインの人格に、連絡係でひと眠りを頼む。 |
| `ask_nap_all()` | 🖥️ | 全人格にひと眠りを頼む。オフの人格の分は取っておき、次にオンにしたときに頼む。 |
| `ask_question(id, text, kind?, choices?, recommend?, question?)` | 💬 | 利用者への質問・承認・連絡を登録するか、答えを待つ自分の質問を聞き直す。 |
| `clone_repo(name)` | 🖥️ 🛟 | 載っているリポジトリの clone 先がなければ clone する。 |
| `connect_backup(repo, visibility?)` | 🖥️ | 設定のリモートを GitHub のリポジトリに設定し（なければ作成する）、push を試す。 |
| `delete_shared_memory(name)` | 🖥️ | 共有のメモリの 1 項目を消す。 |
| `disconnect_backup` | 🖥️ | 設定のリモートを削除する。 |
| `dismiss_question(id)` | 🖥️ | 答えを待つ質問を取り下げ、連絡係で人格に配信する。 |
| `edit_repo(name, emoji?, display_name?, group?, merge_branches?, excluded_dirs?)` | 🖥️ 🛟 | リポジトリの絵文字・表示名・プロファイル・マージを許すブランチ（🖥️ だけ）・対象外フォルダ（どの人格も）を書き換える。 |
| `emergency_resume(repo)` | 🖥️ | 緊急停止中のリポジトリを再開する。マージ権は付け直さない。 |
| `emergency_stop(repo)` | 🖥️ | リポジトリのオンラインの人格を、裏のコマンドも含めて止め、マージ権を外してから、同じセッションでオンに戻す。 |
| `explain_command(persona, seq)` | 🖥️ | 人格が打った Bash のコマンドの解説を、連絡係でサポートに頼む。 |
| `finish_meeting(id, added, restored, removed, report)` | 💬 | 議長のサポートが会議を終え、結果を書き、会議の記録をレポートとして置く。 |
| `flag_digest(message, flagged)` | 🖥️ | メッセージの要約にフラグを付ける・解除する。 |
| `get_backup` | 🖥️ | 設定のリモートと、push の状態を返す。 |
| `get_custom_filter` | 🖥️ | カスタムフィルターのフィルター定義と、ビルドの状態を返す。 |
| `get_issue(repo, issue)` | 🖥️ | issue か PR を 1 件、本文まで GitHub から取得して返す。 |
| `get_issue_log(repo, issue, before?, limit?)` | 🖥️ | 番号を指定した issue か PR 1 件の、オーナー、PR、関連付けた記録、質問、レビューの指摘を、対応中かどうかによらず返す。 |
| `get_meeting` | 🖥️ | 会議の頻度と状態と、前の会議の結果を返す。 |
| `get_persona(id, limit?, after?, before?, until_at?, oldest_first?, at_order?, events_only?, sessions_limit?)` | 💬 🖥️ | 1 人格の状態を返す。記録は絞り込みか件数を付けたときだけ、前のセッションは `sessions_limit` を付けたときだけ足す。 |
| `get_push(endpoint?)` | 🖥️ | Web Push の公開鍵と、ブラウザの購読が通知する種類を返す。 |
| `get_report(name)` | 🖥️ | 速報か日次のまとめか会議の記録の 1 本の md を返す。 |
| `get_shared_memory(name)` | 🖥️ | 共有のメモリの 1 項目の内容を返す。 |
| `get_signin(profile)` | 🖥️ | Claude のプロファイル 1 つのサインインし直しの様子と、知らせている期限を返す。 |
| `import_github_reviews(repo, issue, pr)` | 💬 | PR の GitHub のレビューのうち、まだ取り込んでいないものを、issue のレビューの指摘の 1 つの回として取り込む。 |
| `list_activity` | 🖥️ | 人格ごとの、対応中の issue と PR と、直近の記録を返す。 |
| `list_closed_issues(repo, limit?, before?, before_number?)` | 🖥️ | リポジトリのクローズした issue と、イシューのないクローズした PR を、新しい順に返す。 |
| `list_filters` | 🖥️ | 標準フィルターのフィルター定義と、OFF にしたルールを返す。 |
| `list_findings(repo, issue, pr?)` | 💬 🖥️ | issue のレビューの指摘を回ごとに返す。 |
| `list_flagged_digests` | 💬 🖥️ | フラグを付けたメッセージの要約を、作り直す前と後の要約と返す。 |
| `list_issues(id, repo?, state?, owner?, issues?)` | 💬 | リポジトリの open な issue ごとに、段階（Ready・要検討・外から）、オーナーとキューの位置、対応中か、閉じる open な PR、マージ権の許可リストに入っているかを、den のキャッシュから返す。外からの issue は番号と段階だけを返す。 |
| `list_log_filter` | 🖥️ | ログフィルターの一覧を返す。 |
| `list_merge_rights(id)` | 💬 | 自分のマージ権の種類と、許可リストの issue ごとにそれを閉じる open な PR の番号を返す。許可リストの番号が PR なら、その PR 自身を返す。 |
| `list_my_questions(id)` | 💬 | 答えを待つ自分の質問を返す。 |
| `list_personas` | 💬 🖥️ | 全人格とデーモンの状態を返す。 |
| `list_questions(repo?)` | 🖥️ | 人格ごとの質問を、答え済み・取り下げも含めて返す。 |
| `list_reports(month?, before?, limit?)` | 🖥️ | 速報と日次のまとめと会議の記録を、新しい日から日ごとに返す。 |
| `list_repo_timeline(repo, before?, limit?)` | 🖥️ | リポジトリのメンバー全員の記録と、リポジトリの記録と、全体の記録を、新しい順に返す。 |
| `list_repos` | 🖥️ 🛟 | `repos.json` のリポジトリを、clone 先があるかを添えて返す。 |
| `list_shared_memory` | 🖥️ | 共有のメモリの項目の一覧を返す。 |
| `list_signins` | 🖥️ | den が見張る Claude のプロファイルごとに、使っているアカウントとサインインの期限を返す。 |
| `list_timeline(before?, limit?)` | 🖥️ | コンソールのホームのタイムラインの記録を、新しい順に返す。 |
| `list_work(repo)` | 🖥️ | リポジトリの open な issue と PR、人格ごとのキュー、閉じた PR を返す。 |
| `list_working_issues` | 🖥️ | コンソールのホームの、対応中と最近クローズした issue と PR を返す。 |
| `open_meeting` | 🖥️ | 会議をすぐ開く。 |
| `open_small_meeting(id, topic, participants?, item?)` | 💬 | サポートが、利用者との相談から小さな会議を開き、共有のメモリの項目をまとめて直す。参加者は要るときだけ呼ぶ。 |
| `preview_scan(dir?)` | 🖥️ 🛟 | ディレクトリの下のリポジトリを、登録せずに探して返す。 |
| `propose_core_rule(id, name, title, description, type, text, from_repo?, from_persona?)` | 💬 | 議長のサポートが、コアルールの項目の直しの案を出し、利用者の承認を待つ。 |
| `queue_issue(id, issue, position?)` | 💬 | issue を人格のキューに入れる・並べ替える・移す。 |
| `record_answer(id, question, text, choice?)` | 💬 | チャットで答えをもらった質問を、答えの要約を付けて答え済みにする。 |
| `record_findings(repo, issue, findings, round?, pr?)` | 💬 | issue のレビューの指摘を 1 つの回として記録する。 |
| `record_slip(id, text)` | 💬 | 自分の失敗か頼まれていない操作を、短い文で自分の記録に残す。 |
| `refresh_work(repo)` | 🖥️ | リポジトリの issue と PR を、定期の取得を待たずに GitHub から取得し直し、`list_work` と同じものを返す。 |
| `remove_memory(id, path, moved?)` | 💬 | 議長のサポートが、会議でメモリの項目のファイルを消す。 |
| `remove_push(endpoint)` | 🖥️ | ブラウザの通知の購読を外す。 |
| `request_review(repo, issue)` | 🖥️ | 「要検討」の issue の検討を、連絡係で人格に頼む。 |
| `retire(id)` | 💬 🖥️ | オフラインの担当を人格の一覧から削除する（おいとま）。 |
| `save_custom_filter(text)` | 🖥️ | カスタムフィルターのフィルター定義を書き、ビルドし直す。 |
| `save_diary(id, session, text, split?)` | 💬 | 日記を保存する。 |
| `send_signin_code(profile, code)` | 🖥️ | 承認の後に出たコードを、サインインし直している `claude` に渡す。コードの形のものだけを受け取る。 |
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
| `set_all_green(id, pr, all_green)` | 💬 | 人格が PR にオールグリーンを立てる・取り下げる。 |
| `step_memory_capacity(delta)` | 🖥️ | メモリの容量を 1 つ増やす・減らす。 |
| `split(repo, name, from?, group?)` | 💬 🖥️ | 担当を増やす。 |
| `split_finding(repo, finding)` | 🖥️ | 見送りの指摘を分けた先のないまま別 issue に替え、連絡係で記録した人格に配信する。 |
| `start_signin(profile)` | 🖥️ | Claude のプロファイル 1 つにサインインし直す `claude auth login` を始める。 |
| `stop_issue(repo, issue)` | 🖥️ | キューか対応中の issue か PR をオーナーなしに戻し、オーナーだった人格に、連絡係で作業を止めるよう伝える。 |
| `turn_off(id)` | 💬 🖥️ | 人格をオフにし、自動復帰の対象にしない。 |
| `turn_on(id)` | 💬 🖥️ | 人格をオンにし、自動復帰の対象に戻す。 |
| `unqueue_issue(id, issue)` | 💬 | issue を人格のキューから削除し、オーナーをやめる。 |
| `withdraw_question(id, question, reason)` | 💬 | 自分の質問を理由を付けて取り下げる。 |
| `write_shared_memory(id, name, title, description, type, text, from_repo?, from_persona?)` | 💬 | 議長のサポートが、会議で共有のメモリの項目を書く。 |
