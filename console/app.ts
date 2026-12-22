// den のアプリ（Android の TWA）の中で開いているか。アプリが開いたページは document.referrer が android-app://<パッケージ>/ になる。
// referrer は開いた最初のページにしかないので、見えたらそのタブの sessionStorage に覚える（同じ Chrome のほかのタブには移らない）。
const PACKAGE = "io.github.cognitom.den";
const KEY = "den:app";

/** den のアプリの中で開いているか。 */
export function inApp(): boolean {
  try {
    if (document.referrer.startsWith(`android-app://${PACKAGE}`)) sessionStorage.setItem(KEY, "1");
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** 承認の画面のアドレス（承認の後に localhost へ戻るもの）を、den のアプリで開くリンク。アプリはそのポートで待ち、承認の画面を開く（android/ の MainActivity）。 */
export const appSigninLink = (url: string) => `intent://open?url=${encodeURIComponent(url)}#Intent;scheme=den-signin;package=${PACKAGE};end`;

/** 承認の画面のアドレスを、den のアプリに渡す（このタブのまま、アプリへのリンクへ移る）。 */
export const openInApp = (url: string) => void window.open(appSigninLink(url), "_self");
