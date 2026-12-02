// 始まらない Worker。読み込みの途中で止まり、リクエストを読まない。
const until = Date.now() + 60_000;
while (Date.now() < until) {
  // 塞ぐ
}
