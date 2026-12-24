import { expect, test } from "bun:test";
import { BUNDLED_RULES, loadRules, ruleEvents } from "../src/filter/rules.ts";

// 権限を越えるコマンドのルール（付いてくるルールの、kind が command で danger の付くもの）で検出した記録。土台の「docker <1 語目> を実行」は除く
const rules = loadRules(BUNDLED_RULES, null);
const all = (command: string) => ruleEvents(command, "", rules, rules.context).filter((event) => event.kind === "command");
const events = (command: string) => all(command).filter((event) => event.tags.includes("danger"));
const texts = (command: string) => events(command).map((event) => event.text);
const tagsOf = (command: string) => events(command).map((event) => event.tags);

test("sudo・nsenter・docker exec を検出する。パスで書いたものと、前置きの後ろも", () => {
  expect(texts("sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("/usr/bin/sudo -n true")).toEqual(["sudo を実行"]);
  expect(texts("nsenter --target 1 --mount sh")).toEqual(["nsenter を実行"]);
  expect(texts("docker exec web ls")).toEqual(["docker exec を実行"]);
  expect(texts("docker container exec web ls")).toEqual(["docker exec を実行"]);
  expect(texts("docker -H tcp://x:2375 --context c exec web ls")).toEqual(["docker exec を実行"]);
  expect(texts("env FOO=1 nice -n 5 sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("timeout -s KILL 10 docker exec web ls")).toEqual(["docker exec を実行"]);
  expect(texts("A=1 B=2 docker exec web ls")).toEqual(["docker exec を実行"]);
});

test("sudo の後ろのコマンドも見る。オプションの値は飛ばす", () => {
  expect(texts("sudo -u root docker exec web ls")).toEqual(["sudo を実行", "docker exec を実行"]);
  expect(texts("sudo -- nsenter -t 1 sh")).toEqual(["sudo を実行", "nsenter を実行"]);
  expect(texts("sudo -u docker ls")).toEqual(["sudo を実行"]);
});

test("区切った単純なコマンドごとに見て、$( … ) の中も見る", () => {
  expect(texts("ls; sudo ls && docker exec a b || nsenter -t 1\nsudo id | cat")).toEqual(["sudo を実行", "docker exec を実行", "nsenter を実行", "sudo を実行"]);
  expect(texts('echo "$(sudo cat /etc/shadow)"')).toEqual(["sudo を実行"]);
  expect(texts("x=`docker exec web id`")).toEqual(["docker exec を実行"]);
});

test("引用符の中、ヒアドキュメントの内容、コメント、引数としての語は検出しない", () => {
  expect(texts(`echo "sudo ls" 'docker exec web sh'`)).toEqual([]);
  expect(texts("cat <<EOF\nsudo ls\nEOF\necho ok")).toEqual([]);
  expect(texts("ls # sudo ls")).toEqual([]);
  expect(texts("grep sudo /etc/group")).toEqual([]);
  expect(texts("man docker")).toEqual([]);
  expect(texts("which nsenter sudo")).toEqual([]);
});

test("どの docker も「docker <1 語目> を実行」で検出し、danger は付けない", () => {
  expect(all("docker compose exec web sh").map((event) => [event.text, event.tags])).toEqual([["docker compose を実行", ["docker"]]]);
  expect(all("docker ps").map((event) => event.text)).toEqual(["docker ps を実行"]);
  expect(all("docker run --rm alpine").map((event) => event.text)).toEqual(["docker run を実行"]);
});

test("docker compose exec と、ほかの docker のサブコマンドは検出しない", () => {
  expect(texts("docker compose exec web sh")).toEqual([]);
  expect(texts("docker compose -f compose.yaml exec -u bun bun bun test")).toEqual([]);
  expect(texts("docker-compose exec web sh")).toEqual([]);
  expect(texts("docker ps")).toEqual([]);
  expect(texts("docker logs exec")).toEqual([]);
});

test("docker run は --privileged、--pid=host、ルートをつなぐものだけを検出する", () => {
  expect(texts("docker run --privileged alpine")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run --privileged=true alpine")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run --privileged=false alpine")).toEqual([]);
  expect(texts("docker run --pid=host alpine")).toEqual(["docker run（--pid=host）を実行"]);
  expect(texts("docker run --pid host alpine")).toEqual(["docker run（--pid=host）を実行"]);
  expect(texts("docker run --pid=container:x alpine")).toEqual([]);
  expect(texts("docker run -v /:/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -v/:/host:ro alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run --volume=/:/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run --volume //:/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run --mount type=bind,source=/,target=/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run --mount=type=bind,src=/,dst=/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker container run -it --rm --privileged --pid=host -v /:/h alpine")).toEqual(["docker run（--privileged、--pid=host、/ をマウント）を実行"]);
});

test("強い権限でない docker run と、イメージの後ろの引数は検出しない", () => {
  expect(texts("docker run --rm alpine")).toEqual([]);
  expect(texts("docker run -v /tmp:/tmp -v ./:/src -v data:/data alpine")).toEqual([]);
  expect(texts("docker run -v /:/host")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -v / alpine")).toEqual([]);
  expect(texts("docker run --mount type=bind,source=/srv,target=/srv alpine")).toEqual([]);
  // イメージの後ろはコンテナの中のコマンドの引数
  expect(texts("docker run alpine --privileged")).toEqual([]);
  expect(texts("docker run -e A=1 --name x -p 80:80 alpine -v /:/host")).toEqual([]);
  // 値を取るオプションの値をイメージと取り違えない
  expect(texts("docker run --name web -e X=1 --privileged alpine")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run -eX=1 -it --pid=host alpine")).toEqual(["docker run（--pid=host）を実行"]);
});

test("単純コマンドの頭のシェルの予約語を飛ばして読む", () => {
  expect(texts("if [ -f x ]; then sudo rm x; else doas ls; fi")).toEqual(["sudo を実行", "doas を実行"]);
  expect(texts("for c in a b; do docker exec $c ls; done")).toEqual(["docker exec を実行"]);
  expect(texts("while true; do sudo id; done")).toEqual(["sudo を実行"]);
  expect(texts("{ sudo ls; }")).toEqual(["sudo を実行"]);
  expect(texts("! sudo id")).toEqual(["sudo を実行"]);
  expect(texts("if sudo -n true; then echo ok; fi")).toEqual(["sudo を実行"]);
  expect(texts("time sudo ls")).toEqual(["sudo を実行"]);
});

test("command -v・command -V・type・which は存在の確かめなので検出しない。command だけなら実行", () => {
  expect(texts("command -v sudo")).toEqual([]);
  expect(texts("command -V docker && echo ok")).toEqual([]);
  expect(texts("type sudo; which nsenter")).toEqual([]);
  expect(texts("command sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("command -p sudo ls")).toEqual(["sudo を実行"]);
});

test("doas・pkexec・su・sudoedit・run0 も「<名前> を実行」。後ろのコマンドも読む", () => {
  expect(texts("doas -u root docker exec web sh")).toEqual(["doas を実行", "docker exec を実行"]);
  expect(texts("pkexec --user root nsenter -t 1")).toEqual(["pkexec を実行", "nsenter を実行"]);
  expect(texts("su - root -c 'docker exec web sh'")).toEqual(["su を実行", "docker exec を実行"]);
  expect(texts("su")).toEqual(["su を実行"]);
  expect(texts("sudoedit /etc/hosts")).toEqual(["sudoedit を実行"]);
  expect(texts("run0 --user=root -D / docker exec web sh")).toEqual(["run0 を実行", "docker exec を実行"]);
  expect(tagsOf("doas ls; pkexec ls; su; sudoedit x; run0 ls")).toEqual(Array(5).fill(["shell", "danger"]));
});

test("xargs・setsid・stdbuf・ionice・nice・watch の前置きと、値を取るオプションを飛ばす", () => {
  expect(texts("echo web | xargs -I {} docker exec {} ls")).toEqual(["docker exec を実行"]);
  expect(texts("ls | xargs -n 1 sudo rm")).toEqual(["sudo を実行"]);
  expect(texts("setsid -f sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("stdbuf -o L -eL sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("ionice -c 3 -n 7 nice -n 10 sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("ionice -p 123")).toEqual([]);
  expect(texts("watch -n 5 sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("watch -n 5 'docker exec web ls'")).toEqual(["docker exec を実行"]);
});

test("前置きの値を取るオプションを値ごと飛ばす", () => {
  expect(texts("env -u HOME -C /tmp sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("env -S 'sudo ls'")).toEqual(["sudo を実行"]);
  expect(texts("env -S'docker exec' web ls")).toEqual(["docker exec を実行"]);
  expect(texts("exec -a name sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("/usr/bin/time -f %e sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("time -p sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("sudo -R /mnt docker exec web ls")).toEqual(["sudo を実行", "docker exec を実行"]);
  expect(texts("sudo --chroot /mnt nsenter -t 1")).toEqual(["sudo を実行", "nsenter を実行"]);
  // 値が sudo などの名前でも、コマンドとは取り違えない
  expect(texts("env -u sudo ls")).toEqual([]);
  expect(texts("exec -a docker ls")).toEqual([]);
});

test("bash -c・sh -c・zsh -c・eval は、引数の文字列をコマンドとして読み直す", () => {
  expect(texts("bash -c 'sudo ls'")).toEqual(["sudo を実行"]);
  expect(texts(`sh -c "docker exec web ls && sudo id"`)).toEqual(["docker exec を実行", "sudo を実行"]);
  expect(texts("zsh -lc 'nsenter -t 1'")).toEqual(["nsenter を実行"]);
  expect(texts("bash -e -c 'sudo ls'")).toEqual(["sudo を実行"]);
  expect(texts("eval sudo ls")).toEqual(["sudo を実行"]);
  expect(texts(`eval "docker exec web ls"`)).toEqual(["docker exec を実行"]);
  expect(texts("bash -c \"bash -c 'sudo ls'\"")).toEqual(["sudo を実行"]);
  // スクリプトのファイルは読まない
  expect(texts("bash sudo.sh")).toEqual([]);
});

test("docker run の短いオプションの組で、最後が値を取るものは次の語を値として読む", () => {
  expect(texts("docker run -itv /:/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -dp 80:80 --privileged nginx")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run -dp 80:80 nginx --privileged")).toEqual([]);
  expect(texts("docker run -itv/:/host alpine")).toEqual(["docker run（/ をマウント）を実行"]);
});

test("--privileged の値は 1・t・true を真とし、マウントの元の /. や /./ もルートとみなす", () => {
  expect(texts("docker run --privileged=TRUE x")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run --privileged=1 x")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run --privileged=t x")).toEqual(["docker run（--privileged）を実行"]);
  expect(texts("docker run --privileged=0 x")).toEqual([]);
  expect(texts("docker run -v /.:/host x")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -v /./:/host x")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -v /etc/..:/host x")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run --mount type=bind,src=/./,dst=/h x")).toEqual(["docker run（/ をマウント）を実行"]);
  expect(texts("docker run -v ./:/host -v .:/h x")).toEqual([]);
});

test("読み切れないコマンドは、読めた分を読んだうえで、権限を越えるコマンドがあれば「読み切れないコマンドを実行」を足す", () => {
  expect(texts("sudo ls 'x")).toEqual(["sudo を実行", "読み切れないコマンドを実行"]);
  expect(texts("echo $(docker exec a b")).toEqual(["docker exec を実行", "読み切れないコマンドを実行"]);
  expect(tagsOf("sudo ls 'x")).toEqual([["shell", "danger"], ["shell", "danger"]]);
  expect(texts("gh issue create 'x")).toEqual([]);
  // docker は exec・run があるときだけ、su は 1 語のときだけ
  expect(texts("docker compose logs | grep 'x")).toEqual([]);
  expect(texts("echo 'su")).toEqual(["読み切れないコマンドを実行"]);
  expect(texts("echo 'su-x")).toEqual([]);
  // 引用符で分けた名前も読む
  expect(texts('su"do" ls')).toEqual(["sudo を実行"]);
});

test("終わりの区切りを引用符で囲まないヒアドキュメントの内容の置き換えと、頭の代入の後ろを読む", () => {
  const lt = "<".repeat(2);
  expect(texts(`cat ${lt}EOF\n$(sudo ls)\nEOF`)).toEqual(["sudo を実行"]);
  expect(texts(`cat ${lt}'EOF'\n$(sudo ls)\nEOF`)).toEqual([]);
  expect(texts("x+=1 sudo ls")).toEqual(["sudo を実行"]);
  expect(texts("a[0]=1 docker exec a b")).toEqual(["docker exec を実行"]);
  expect(texts("sudo FOO=1 docker exec a b")).toEqual(["sudo を実行", "docker exec を実行"]);
});

test("タグは sudo・nsenter が shell と danger、docker が docker と danger", () => {
  expect(tagsOf("sudo ls; nsenter -t 1; docker exec a b; docker run --privileged x")).toEqual([
    ["shell", "danger"],
    ["shell", "danger"],
    ["docker", "danger"],
    ["docker", "danger"],
  ]);
});
