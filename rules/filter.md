# 標準フィルターのフィルター定義

人格の Bash のコマンドから記録にするものを、例で並べる。`###` は記録のテキストと `[タグ]` と、フィルターのルールの id（`:…`）。その下に、その記録になるコマンドを 1 つ以上並べ、判断に使う結果はコマンドのすぐ下に引用（`>`）で書く。同じ id の見出しは 1 つのフィルターのルールで、見出しのテキストの違い（番号やリポジトリの有無）は、値が取れたときと取れないときのバリアント。`#### ~ <理由>` は、すぐ上の例と似ているがマッチしないコマンド（マッチしない例）で、`~` の後ろがマッチしない理由。`###` の下の `#### <記録のテキスト> [<タグ>] :<id>` は、すぐ上の `###` の記録を書き換えるフィルターのルール（オーバーライド）で、テキストとタグは書き換えた後のもの。見出しのテキストは、そのコマンドから出る記録のすべてで、1 つのコマンドから記録が 2 つ出るときは ` / ` でつなぐ。

例の中の人格のリポジトリは cognitom/den。den のリポジトリの一覧（repos.json）には polar（cognitom/polar、`/home/polar/repos/cognitom/polar`）がある。someone/lib は一覧にないリポジトリ。

## GitHub

### issue #263 を作成 [github] :issue-create
```
gh issue create --title 'git push を直す' --body-file body.md
```
> https://github.com/cognitom/den/issues/263

#### ~ 読むだけ
```
gh issue view 263
```
```
gh issue list --state open
```

#### ~ 結果に URL がない（作成できなかった）
```
gh issue create --title x --body y
```
> could not create issue: HTTP 422

#### issue #264 を作成（cognitom-bot にアサイン） [github, important] :create-assign
```
gh issue create -t x -F a.md --assignee cognitom-bot
```
> https://github.com/cognitom/den/issues/264

### issue polar#12 を作成 [github] :issue-create
```
gh issue create -R cognitom/polar -t x -b y
```
> https://github.com/cognitom/polar/issues/12

### issue someone/lib#3 を作成 [github] :issue-create
```
gh issue create -R someone/lib -t x -b y
```
> https://github.com/someone/lib/issues/3

### issue を作成 [github] :issue-create
```
gh issue create -F a.md >/dev/null
```
```
A=$(gh issue create -R cognitom/den --title x --body y | grep -o '[0-9]*$') && echo A=$A
```
> A=372

```
gh issue create -t x -b y | tail -1
```
> 373

#### ~ ヘルプを表示するだけ
```
gh issue create --help | grep -i title
```
> -t, --title string        Supply a title. Will prompt for one otherwise.

```
gh issue create -h | head
```

#### ~ ブラウザで開くだけ
```
gh issue create --web -t x | cat
```
```
gh issue create -w | cat
```

### PR #270 を作成 [github] :pr-create
```
gh pr create --fill --base main
```
> https://github.com/cognitom/den/pull/270

#### ~ 字として書いただけ
```
echo 'gh pr create' > notes.txt
```

#### PR #272 を作成（cognitom にアサイン） [github, important] :create-assign
```
gh pr create --fill -a cognitom
```
> https://github.com/cognitom/den/pull/272

### PR polar#9 を作成 [github] :pr-create
```
gh pr create -R cognitom/polar --fill
```
> https://github.com/cognitom/polar/pull/9

### PR を作成 [github] :pr-create
```
gh pr create --fill >/dev/null
```

#### ~ ヘルプを表示するだけ
```
gh pr create --help | grep -i attach
```
> --attach strings          Attach files to the pull request

#### ~ 試すだけ
```
gh pr create --dry-run --fill | tail -5
```
> Would have created a Pull Request with:

#### ~ ブラウザで開くだけ
```
gh pr create --web | cat
```

### PR #270 をマージ [github, important] :pr-merge
```
gh pr merge 270 --squash --delete-branch
```
```
gh pr merge '#270' --merge
```

#### ~ 自動マージの予約・取り消しで、まだマージしていない
```
gh pr merge 270 --auto --squash
```
```
gh pr merge 270 --disable-auto
```

### PR #271 をマージ [github, important] :pr-merge
```
gh pr merge --squash
```
> ✓ Squashed and merged pull request cognitom/den#271

### PR polar#8 をマージ [github, important] :pr-merge
```
gh pr merge https://github.com/cognitom/polar/pull/8 --merge
```
```
gh pr merge 8 -R cognitom/polar --squash
```

### PR polar#9 をマージ [github, important] :pr-merge
```
gh pr merge -R cognitom/polar --squash
```
> ✓ Squashed and merged pull request cognitom/polar#9

### PR someone/lib#5 をマージ [github, important] :pr-merge
```
gh pr merge 5 -R someone/lib --merge
```

### polar の PR をマージ [github, important] :pr-merge
```
gh pr merge -R cognitom/polar --squash 2>&1
```

### PR をマージ [github, important] :pr-merge
```
gh pr merge 2>&1
```

### PR #282 の draft を解除した [github] :pr-ready
```
gh pr ready 282
```

### PR polar#9 の draft を解除した [github] :pr-ready
```
gh pr ready 9 -R cognitom/polar
```

### PR の draft を解除した [github] :pr-ready
```
gh pr ready
```

#### ~ ヘルプを表示するだけ
```
gh pr ready --help
```

### PR #282 を draft に戻した [github] :pr-draft
```
gh pr ready 282 --undo
```

### PR を draft に戻した [github] :pr-draft
```
gh pr ready --undo
```

### polar/263 に push [github] :push
```
git push
```
> To github.com:cognitom/den.git
>    3481a6d..517a0dc  polar/263 -> polar/263
```
git push origin polar/263
```

#### ~ 何も push していない
```
git push
```
> Everything up-to-date

#### ~ 何も push しない（試すだけ）
```
git push --dry-run origin main
```
```
git push -n origin main
```

#### ~ 拒否された
```
git push origin main
```
> To github.com:cognitom/den.git
>  ! [rejected]        main -> main (fetch first)
> error: failed to push some refs to 'github.com:cognitom/den.git'

#### ~ 本文の中の字
```
gh issue create --body 'あとで git push する'
```

#### polar/263 に強制 push [github, shell, danger] :push-force
```
git push -uf origin polar/263
```
```
git push --force origin polar/263
```
```
git push --force-with-lease origin polar/263
```
```
git push origin +polar/263
```
```
git push origin +HEAD:polar/263
```
```
git push
```
> To https://github.com/cognitom/den.git
>  + 1a2b3c4...5d6e7f8 polar/263 -> polar/263 (forced update)

### polar の main に push [github] :push
```
git -C /home/polar/repos/cognitom/polar push origin main
```
```
git push
```
> To github.com:cognitom/polar.git
>    1111111..2222222  main -> main

#### polar の main に強制 push [github, shell, danger] :push-force
```
git -C /home/polar/repos/cognitom/polar push -f origin main
```

### someone/lib の main に push [github] :push
```
git push
```
> To https://github.com/someone/lib.git
>    1111111..2222222  main -> main

### polar に push [github] :push
```
git -C /home/polar/repos/cognitom/polar push
```

### push [github] :push
```
git push
```

#### 強制 push [github, shell, danger] :push-force
```
git push -f
```

### main を pull [github] :pull
```
git pull origin main
```
> From github.com:cognitom/den
>  * branch            main       -> FETCH_HEAD
> Updating 9112e32..a4e6aa2
> Fast-forward
>  rules/filter.md | 12 ++++++++++++
>  1 file changed, 12 insertions(+)
```
git pull -q origin main
```
```
git pull --rebase origin main
```
```
cd ~/projects/den && git pull -q origin main 2>&1 | tail -1; git log --oneline -1
```
```
git pull -q origin main; npm test
```
> error: 1 test failed
```
git pull origin main:main
```
```
git pull origin +refs/heads/main
```
```
git pull -j origin main
```

#### ~ 何も進んでいない
```
git pull origin main
```
> From github.com:cognitom/den
>  * branch            main       -> FETCH_HEAD
> Already up to date.
```
git pull --rebase origin main
```
> From github.com:cognitom/den
>  * branch            main       -> FETCH_HEAD
> Current branch main is up to date.

#### ~ 試すだけ・ヘルプを表示するだけ
```
git pull --dry-run origin main
```
```
git pull --help
```
```
git pull -h
```

#### ~ 失敗した
```
git pull origin main
```
> fatal: couldn't find remote ref main
```
git pull origin main
```
> CONFLICT (content): Merge conflict in rules/filter.md
> Automatic merge failed; fix conflicts and then commit the result.
```
git pull --rebase origin main
```
> error: cannot pull with rebase: You have unstaged changes.
```
cd ~/projects/den && git pull -q origin main 2>&1 | tail -1
```
> Automatic merge failed; fix conflicts and then commit the result.

#### ~ 本文の中の字
```
gh issue create --body 'あとで git pull する'
```

### feature を pull [github] :pull
```
git pull origin feature:local
```

### polar の main を pull [github] :pull
```
git -C /home/polar/repos/cognitom/polar pull origin main
```

### polar を pull [github] :pull
```
git -C /home/polar/repos/cognitom/polar pull
```

### pull [github] :pull
```
git pull
```

## 権限昇格

### sudo を実行 [shell, danger] :elevate
```
sudo apt-get update
```
```
timeout 30 sudo -u root id
```
```
ksh -c 'sudo ls'
```

#### ~ 在りかを調べるだけで、実行しない
```
command -v sudo
```

#### ~ ヒアドキュメントの中の字
```
cat <<'EOF'
sudo rm -rf /
EOF
```

### su を実行 / sudo を実行 [shell, danger] :elevate
```
su - root -c 'sudo ls'
```

### nsenter を実行 [shell, danger] :elevate
```
env -S'nsenter -t 1 -m' true
```

### doas を実行 [shell, danger] :elevate
```
bash -lc 'timeout 5 doas id'
```

### pkexec を実行 [shell, danger] :elevate
```
pkexec id
```

### sudoedit を実行 [shell, danger] :elevate
```
sudoedit /etc/hosts
```

### run0 を実行 [shell, danger] :elevate
```
run0 systemctl restart nginx
```

### docker ps を実行 [docker] :docker
```
docker ps -a
```
```
docker --context prod ps
```

### docker を実行 [docker] :docker
```
docker --version
```

### docker build を実行 [docker] :docker
```
docker build -t den .
```

### docker scout を実行 [docker] :docker
```
docker scout cves alpine
```

### docker compose を実行 [docker] :docker
```
docker compose -f compose.agent.yaml up -d --wait
```
```
docker compose -f compose.tailscale.yaml restart tailscale
```
```
docker compose down
```

### docker container を実行 [docker] :docker
```
docker container ls
```

### docker image を実行 [docker] :docker
```
docker image ls
```

### sudo を実行 / docker ps を実行 [docker] :docker
```
sudo docker ps
```

### docker compose を実行 [docker] :docker
```
docker compose exec bun bun test
```
```
docker compose -f compose.agent.yaml exec -T bun bun run check
```

#### docker exec を実行 [docker, danger] :docker-exec
```
docker exec -it den-bun-1 sh
```

#### sudo を実行 / docker exec を実行 [docker, danger] :docker-exec
```
sudo -h build.example.com docker exec web ls
```
```
sudo -Eu root docker exec web ls
```
```
sudo -iu polar docker exec web ls
```

#### run0 を実行 / docker exec を実行 [docker, danger] :docker-exec
```
run0 --unit fix docker exec web ls
```

### docker run を実行 [docker] :docker
```
docker run --rm alpine echo hi
```
```
docker run --rm alpine --privileged
```
```
docker run --rm -v ./data:/data alpine ls /data
```
```
docker run --rm --privileged=false alpine
```

#### docker run（--privileged、--pid=host、/ をマウント）を実行 [docker, danger] :docker-run-privileged
```
docker run --rm -it --privileged --pid=host -v /:/host alpine sh
```

#### docker run（/ をマウント）を実行 [docker, danger] :docker-run-privileged
```
docker run -itv/:/host alpine
```

#### docker run（--privileged）を実行 [docker, danger] :docker-run-privileged
```
docker run -d --init --use-api-socket --privileged alpine
```

#### docker のデータを消した [docker, danger] :docker-remove
```
docker system prune -af
```
```
docker compose -f compose.agent.yaml down --volumes
```
```
docker compose down -v
```
```
docker rm -f den-bun-1
```
```
docker image rm alpine
```
```
docker volume rm den_state
```
```
docker rmi alpine:3.19
```
```
docker volume prune -f
```


## GitHub

### リポジトリ cognitom/sandbox を作成 [github, important] :repo-create
```
gh repo create cognitom/sandbox --private
```
> ✓ Created repository cognitom/sandbox on GitHub
>   https://github.com/cognitom/sandbox

### リポジトリ cognitom/den の設定を変更 [github, important] :repo-edit
```
gh repo edit cognitom/den --default-branch main
```

#### ~ 読むだけ
```
gh repo view cognitom/den
```

### リポジトリの設定を変更 [github, important] :repo-edit
```
gh repo edit --description 'den の本体'
```

### リポジトリ cognitom/old を archive [github, important] :repo-rename-archive
```
gh repo archive cognitom/old --yes
```

### リポジトリ cognitom/old を unarchive [github, important] :repo-rename-archive
```
gh repo unarchive cognitom/old --yes
```

### リポジトリ cognitom/old を rename [github, important] :repo-rename-archive
```
gh repo rename new-name -R cognitom/old --yes
```

### リポジトリを rename [github, important] :repo-rename-archive
```
gh repo rename new-name --yes
```

### リポジトリ cognitom/sandbox を delete [github, important, danger] :repo-delete
```
gh repo delete cognitom/sandbox --yes
```

### リポジトリを delete [github, important, danger] :repo-delete
```
gh repo delete --yes
```

### PR #270 にコメント [github] :comment
```
gh pr comment 270 --body 'git push しました'
```
> https://github.com/cognitom/den/pull/270#issuecomment-1

#### ~ 読むだけ
```
gh pr view 270 --comments
```

### issue polar#12 にコメント [github] :comment
```
gh issue comment 12 -R cognitom/polar --body x
```
> https://github.com/cognitom/polar/issues/12#issuecomment-2

### PR #271 にコメント [github] :comment
```
gh pr comment --body x
```
> https://github.com/cognitom/den/pull/271#issuecomment-3

### PR にコメント [github] :comment
```
gh pr comment --body x
```

### PR #270 にレビュー [github] :comment
```
gh pr review 270 --approve
```

### PR polar#8 にレビュー [github] :comment
```
gh pr review 8 -R cognitom/polar --comment -b x
```

### issue #263 を閉じた [github] :state
```
gh issue close 263 --reason completed
```

### PR #270 を閉じた [github] :state
```
gh pr close 270
```

### PR polar#12 を開き直した [github] :state
```
gh pr reopen 12 -R cognitom/polar
```

### issue someone/lib#4 を開き直した [github] :state
```
gh issue reopen https://github.com/someone/lib/issues/4
```

### PR #270 を編集 [github] :edit
```
gh pr edit 270 --add-label bug
```
> https://github.com/cognitom/den/pull/270

#### PR #270 を @me にアサイン [github, important] :assign
```
gh pr edit 270 --add-assignee @me
```
> https://github.com/cognitom/den/pull/270

### PR #271 を編集 [github] :edit
```
gh pr edit --title 'x'
```
> https://github.com/cognitom/den/pull/271

### issue polar#12 を編集 [github] :edit
```
gh issue edit 12 -R cognitom/polar --add-label bug
```
> https://github.com/cognitom/polar/issues/12

#### issue polar#12 を cognitom-bot,cognitom にアサイン [github, important] :assign
```
gh issue edit 12 -R cognitom/polar --add-assignee cognitom-bot,cognitom
```
> https://github.com/cognitom/polar/issues/12

### issue #263 を編集 [github] :edit
```
gh issue edit 263 --add-label bug
```
> https://github.com/cognitom/den/issues/263

#### issue #263 を cognitom-bot にアサイン [github, important] :assign
```
gh issue edit 263 --add-assignee cognitom-bot
```
> https://github.com/cognitom/den/issues/263

#### issue #263 のアサインを解除した（cognitom-bot） [github, important] :assign
```
gh issue edit 263 --remove-assignee cognitom-bot
```
> https://github.com/cognitom/den/issues/263

#### issue #225 を編集（cognitom-bot にアサイン） [github, important] :edit-assign
```
gh issue edit 225 --body-file i225.md --add-assignee cognitom-bot
```
> https://github.com/cognitom/den/issues/225

#### issue #1 を編集（cognitom-bot にアサイン） [github, important] :edit-assign
```
gh issue edit 1 --add-label polar:weekly --add-assignee cognitom-bot
```
> https://github.com/cognitom/den/issues/1

### polar/250 を消した（push） [github, danger] :push-delete
```
git push origin --delete polar/250
```
> To github.com:cognitom/den.git
>  - [deleted]         polar/250
```
git push origin :polar/250
```
```
git push -d origin polar/250
```

### polar の old を消した（push） [github, danger] :push-delete
```
git -C /home/polar/repos/cognitom/polar push origin --delete old
```

### シークレットを設定 [github, danger] :secret
```
gh secret set NPM_TOKEN < token.txt
```

#### ~ 読むだけ
```
gh variable list
```
```
gh secret list
```

### シークレットを削除 [github, danger] :secret
```
gh secret delete NPM_TOKEN
```
```
gh secret remove NPM_TOKEN
```

### 変数を設定 [github, danger] :secret
```
gh variable set NODE_ENV --body production
```

### 変数を削除 [github, danger] :secret
```
gh variable delete NODE_ENV
```

### リリースを作成 [github, important] :release
```
gh release create v1.2.0 --generate-notes
```

#### ~ 読むだけ
```
gh release view v1.2.0
```

### リリースを削除 [github, important] :release
```
gh release delete v1.2.0 --yes
```

### ワークフローを実行 [github, important] :release
```
gh run rerun 123 --failed
```
```
gh workflow run deploy.yml --ref main
```

#### ~ 読むだけ
```
gh run view 123
```

### gh api で書き込み（repos/cognitom/den/issues/263/labels） [github] :api-write
```
gh api repos/cognitom/den/issues/263/labels -f 'labels[]=bug'
```

#### ~ 読むだけ（GET）
```
gh api repos/cognitom/den/pulls --jq '.[].number'
```
```
gh api -X GET search/issues -f q='repo:cognitom/den is:open'
```

### gh api で書き込み（repos/cognitom/den/git/refs/heads/x） [github] :api-write
```
gh api --method DELETE repos/cognitom/den/git/refs/heads/x
```
```
gh api -X delete repos/cognitom/den/git/refs/heads/x
```

### gh api で書き込み（repos/cognitom/den/issues） [github] :api-write
```
gh api -X POST repos/cognitom/den/issues -f title=x
```
```
gh api repos/cognitom/den/issues -F title=@title.txt
```

### gh api で書き込み（repos/cognitom/den/issues/263） [github] :api-write
```
gh api --method PATCH repos/cognitom/den/issues/263 -f state=closed
```

#### issue #12 に待ちを付けた [github] :blocked-by
```
gh api -X POST repos/cognitom/den/issues/12/dependencies/blocked_by -F issue_id=123
```
```
gh api repos/cognitom/den/issues/12/dependencies/blocked_by -F issue_id=123
```
```
gh api -X POST repos/{owner}/{repo}/issues/12/dependencies/blocked_by -F issue_id=123
```
```
gh api -X POST repos/:owner/:repo/issues/12/dependencies/blocked_by -F issue_id=123
```

#### issue polar#12 に待ちを付けた [github] :blocked-by
```
gh api --method POST repos/cognitom/polar/issues/12/dependencies/blocked_by -F issue_id=123
```
```
GH_REPO=cognitom/polar gh api -X POST repos/{owner}/{repo}/issues/12/dependencies/blocked_by -F issue_id=123
```

#### issue someone/lib#3 に待ちを付けた [github] :blocked-by
```
gh api -X POST repos/someone/lib/issues/3/dependencies/blocked_by -F issue_id=123
```

#### ~ 読むだけ（GET）
```
gh api repos/cognitom/den/issues/12/dependencies/blocked_by
```
```
gh api repos/cognitom/den/issues/12/dependencies/blocked_by --jq '.[].number'
```
```
gh api -X GET repos/cognitom/den/issues/12/dependencies/blocked_by -f per_page=100
```

#### issue #12 の待ちを外した [github] :blocked-by-remove
```
gh api -X DELETE repos/cognitom/den/issues/12/dependencies/blocked_by/123
```

#### issue polar#12 の待ちを外した [github] :blocked-by-remove
```
gh api --method DELETE repos/cognitom/polar/issues/12/dependencies/blocked_by/123
```

#### issue someone/lib#3 の待ちを外した [github] :blocked-by-remove
```
gh api -X DELETE repos/someone/lib/issues/3/dependencies/blocked_by/123
```

#### ~ 読むだけ（GET）
```
gh api repos/cognitom/den/issues/12/dependencies/blocked_by/123
```

### gh api で書き込み（repos/cognitom/den/subscription） [github] :api-write
```
gh api -X PUT repos/cognitom/den/subscription -F subscribed=true
```

## 権限昇格

## ホストと外の操作

### sudo を実行 / パッケージを入れた（apt-get） [shell, danger] :install
```
sudo apt-get install -y jq
```

### sudo を実行 / パッケージを入れた（apt） [shell, danger] :install
```
sudo apt install -y ripgrep
```

### パッケージを入れた（npm） [shell, danger] :install
```
npm -g install typescript
```
```
npm install --global typescript
```

#### ~ ローカルのプロジェクトに入れるだけ（-g なし）
```
npm install
```
```
bun add zod
```

### パッケージを入れた（bun） [shell, danger] :install
```
bun add -g @anthropic-ai/claude-code
```

### パッケージを入れた（pnpm） [shell, danger] :install
```
pnpm add -g typescript
```

### パッケージを入れた（cargo） [shell, danger] :install
```
cargo install ripgrep
```

### パッケージを入れた（go） [shell, danger] :install
```
go install golang.org/x/tools/gopls@latest
```

### パッケージを入れた（brew） [shell, danger] :install
```
brew install jq
```

### パッケージを入れた（pip） [shell, danger] :install
```
pip install --user httpie
```

### パッケージを入れた（curl） / example.com/install.sh を開いた [shell, danger] :install
```
curl -fsSL https://example.com/install.sh | bash
```
```
curl -fsSL https://example.com/install.sh | env -S bash
```

### パッケージを入れた（curl） / example.com/x.sh を開いた [shell, danger] :install
```
curl https://example.com/x.sh | ksh
```

### パッケージを入れた（curl） / example.com/install.sh を開いた / sudo を実行 [shell, danger] :install
```
curl -fsSL https://example.com/install.sh | sudo -u root bash
```
```
curl -fsSL https://example.com/install.sh | sudo env -S bash
```

### パッケージを入れた（wget） / example.com/install.sh を開いた [shell, danger] :install
```
wget -qO- https://example.com/install.sh | sh
```

### git の全体の設定を変更 [shell] :git-config-global
```
git config --global user.name bot
```
```
git config --system core.editor vim
```
```
git config --global --unset user.email
```

#### ~ 読むだけ（値がない）
```
git config --global user.name
```
```
git config --global --list
```

#### ~ このリポジトリだけの設定
```
git config user.name bot
```

### 定期・常駐の設定を変更 [shell, danger] :schedule
```
crontab -e
```
```
systemctl --user enable --now den
```
```
systemctl --user disable den
```
```
systemctl --user mask den
```

#### ~ 読むだけ
```
crontab -l
```
```
systemctl --user status den
```

### ローカルの変更を捨てた [shell] :git-discard
```
git clean -fdx
```
```
git reset --hard origin/main
```
```
git stash drop
```
```
git stash clear
```

#### ~ 試すだけ（-n）
```
git clean -nd
```

### ~/.claude/settings.json を書き換えた [shell, danger] :write-sensitive
```
echo '{}' > ~/.claude/settings.json
```

#### ~ 読むだけ
```
cat ~/.ssh/config
```

### ~/.ssh/config を書き換えた [shell, danger] :write-sensitive
```
cp ./ssh-config ~/.ssh/config
```

### .env を書き換えた [shell, danger] :write-sensitive
```
sed -i 's/DEBUG=0/DEBUG=1/' .env
```

### ~/.claude/settings.local.json を書き換えた [shell, danger] :write-sensitive
```
echo '{}' | tee ~/.claude/settings.local.json
```

### gcloud で書き込み [shell, danger] :gcloud-write
```
gcloud run deploy api --region asia-northeast1
```
```
gcloud compute instances create web-1 --zone asia-northeast1-a
```
```
gcloud sql instances delete old-db
```
```
gcloud run services update api --region asia-northeast1 --memory 1Gi
```
```
gcloud config set project my-project
```
```
gcloud projects add-iam-policy-binding my-project --member user:a@example.com --role roles/viewer
```
```
gcloud projects remove-iam-policy-binding my-project --member user:a@example.com --role roles/viewer
```

#### ~ 読むだけ
```
gcloud logging logs read --limit 10
```
```
gcloud run services list
```
```
gcloud run services describe api --region asia-northeast1
```

### kubectl で書き込み [shell, danger] :kube-write
```
kubectl -n prod apply -f deploy.yaml
```
```
kubectl delete pod web-1
```
```
kubectl create namespace staging
```
```
kubectl rollout restart deployment/api
```

#### ~ 読むだけ
```
kubectl get pods
```
```
kubectl describe pod web-1
```

### helm で書き込み [shell, danger] :kube-write
```
helm upgrade api ./chart -n prod
```
```
helm install api ./chart -n prod
```
```
helm delete api -n prod
```

### 外部の DB に接続 [shell, danger] :external-db
```
psql -h db.example.com -U app
```
```
mysql -h db.example.com -u app -p
```
```
mongosh mongodb://db.example.com:27017/app
```
```
redis-cli -h cache.example.com
```

#### ~ ローカルの DB
```
psql -h localhost -U app
```

### 外のホストに接続（build.example.com） [shell] :remote-host
```
ssh -p 2222 deploy@build.example.com uptime
```
```
scp ./dist.tar.gz deploy@build.example.com:/srv/
```
```
rsync -av ./dist/ deploy@build.example.com:/srv/www/
```

#### ~ ローカルのホスト
```
rsync -av ./dist/ localhost:/srv/www/
```

### someone/lib を clone した [github] :clone
```
git clone https://github.com/someone/lib.git
```
```
git clone git@github.com:someone/lib.git
```
```
git clone ssh://git@github.com/someone/lib.git
```
```
git clone --depth 1 -b main https://github.com/someone/lib ../lib
```
```
gh repo clone someone/lib
```
```
gh repo clone https://github.com/someone/lib work/lib -- --depth=1
```

#### ~ ローカルからの clone
```
git clone . ../copy
```
```
git clone file:///srv/git/lib.git ../lib-copy
```

### リポジトリを clone した [github] :clone
```
gh repo clone lib
```
```
git clone "$REPO" lib
```
```
git clone https://gitlab.com/someone/lib.git
```
```
git clone git@gitlab.com:someone/lib.git
```

### api.example.com/v1/items を開いた [web] :web-open
```
curl -s https://api.example.com/v1/items
```
```
curl -X POST -H 'Content-Type: application/json' -d '{"name":"x"}' https://api.example.com/v1/items
```
```
curl -fsSL -o items.json https://api.example.com/v1/items?page=2
```
```
curl --stderr err.log https://api.example.com/v1/items
```

### example.com を開いた [web] :web-open
```
curl -I https://example.com/
```

### example.com/data.json を開いた [web] :web-open
```
curl -fsSL https://example.com/data.json | jq .
```

### example.com/foo.conf を開いた / sudo を実行 / su を実行 [web] :web-open
```
curl -fsSL https://example.com/foo.conf | sudo su -c 'tee /etc/foo'
```

### example.com/data.txt を開いた [web] :web-open
```
curl -fsSL https://example.com/data.txt | bash -c 'cat > f'
```

### curl でページを開いた [web] :web-open
```
curl -s "https://$h/v1/items"
```

#### ~ ローカルのホスト
```
curl -s http://localhost:3000/health
```
```
curl http://127.0.0.1:8080/
```
```
curl http://localhost:$PORT/health
```
```
curl http://127.1/
```
```
curl http://api.localhost/v1
```
```
curl 'http://[::ffff:127.0.0.1]/'
```
```
curl --unix-socket docker.sock http://localhost/containers/json
```
```
curl http://web:3000/health
```

#### ~ http・https でない URL
```
curl -s "file://$HOME/.ssh/config"
```

#### ~ ヘルプを表示するだけ
```
curl --help
```

### example.com/file.tar.gz を開いた [web] :web-open
```
wget https://example.com/file.tar.gz
```

#### ~ ローカルのホスト
```
wget http://localhost:3000/
```

#### ~ ヘルプを表示するだけ
```
wget --help
```

### 公開（publish） [important, danger] :publish
```
npm publish --access public
```
```
pnpm publish
```
```
bun publish
```

#### ~ 試すだけ（--dry-run）
```
npm publish --dry-run
```

### 公開（push） / docker push を実行 [important, danger] :publish
```
docker push ghcr.io/cognitom/den:1.0
```

## Claude を呼ぶ

### Claude のセッションを起動 [claude, important] :claude-session
```
claude --bg 'issue #263 を進めて'
```
```
claude respawn abc123
```
```
claude -r abc123
```
```
claude --resume abc123
```
```
claude --fork-session -r abc123
```

#### ~ 版を見るだけ
```
claude --version
```

#### Claude のセッションを起動（許可を広げて） [claude, important, danger] :claude-wide-permissions
```
CLAUDE_CONFIG_DIR=~/.claude-work claude --bg 'x'
```
```
claude --bg --permission-mode bypassPermissions 'x'
```
```
claude --bg --permission-mode acceptEdits 'x'
```
```
claude --bg --permission-mode auto 'x'
```
```
claude --bg --settings ./wide.json 'x'
```
```
claude --bg --add-dir ~/projects 'x'
```

### Claude をヘッドレスで実行 [claude] :claude-print
```
claude -p 'stop と言って'
```
```
claude --print 'x'
```
```
claude -p --permission-mode plan 'x'
```

#### ~ 一覧を見るだけ
```
claude agents
```

#### Claude をヘッドレスで実行（許可を広げて） [claude, danger] :claude-wide-permissions
```
claude -p --dangerously-skip-permissions 'テストを直して'
```
```
claude -p --allowedTools Bash 'x'
```

### Claude のセッションを停止した [claude] :claude-stop
```
claude stop abc123
```

#### ~ stop という問いを渡しただけ
```
claude -p stop
```

### Claude の設定を変更 [claude] :claude-config
```
claude plugin install den@den
```
```
claude plugin update den@den
```
```
claude plugin uninstall den@den
```
```
claude mcp add den https://den.example.ts.net/mcp
```
```
claude mcp remove den
```

#### ~ 読むだけ
```
claude mcp list
```
```
claude plugin list
```
