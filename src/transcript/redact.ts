/**
 * 記録のフィールド（コマンド、メッセージの本文、ツールの入力）に残す前に、秘密らしいものを `***` に伏せる。
 * - URL の利用者名とパスワード
 * - `Authorization:` に続く値
 * - 名前に `token`・`password`・`passwd`・`secret`・`key` を含むオプションの値（`--token=…`、`--password …`）
 * - 名前に `token`・`password`・`passwd`・`secret`・`key`・`code`・`credential`・`signature` を含む `name=value` の値（`?code=…`、`X-Amz-Signature=…`）
 * - `ghp_`・`gho_`・`ghs_`・`github_pat_`・`sk-`・`xox` で始まる語
 * - 環境変数の代入（`FOO=…`）の値（コマンドだけ。`redactCommand`）
 */

export const MASK = "***";

/** 秘密を含みそうな名前。 */
const SECRET_NAME = /token|password|passwd|secret|key/i;

/** ツールの入力のキーで、秘密を含みそうな語。 */
const SECRET_WORDS = new Set(["token", "tokens", "password", "passwd", "passphrase", "secret", "secrets", "credential", "credentials", "cookie", "cookies", "auth", "authorization", "signature"]);

/** ツールの入力のキーで、秘密を含みそうな語の終わり（`accesstoken`・`clientsecret` など、区切りのない名前）。 */
const SECRET_ENDS = /(?:token|password|passwd|secret)s?$/;

/** ツールの入力のキーで、秘密を含みそうな 2 語の並び（`api_key`・`apiKey`・`APIKEY` など）。 */
const SECRET_PAIRS = new Set(["apikey", "privatekey", "accesskey", "secretkey", "signingkey", "clientkey"]);

/**
 * ツールの入力のキーの名前が秘密らしいか。語（`_`・`-`・`.`・空白と大文字の頭で区切る）で見る。
 * `issue_key`・`keywords`・`author`・`session_id` は当てない。
 */
export function secretField(name: string): boolean {
  const words = name
    .slice(0, 200)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word, at) => SECRET_WORDS.has(word) || SECRET_ENDS.test(word) || SECRET_PAIRS.has(word) || SECRET_PAIRS.has(`${word}${words[at + 1] ?? ""}`));
}

/** `name=value` の秘密を含みそうな名前。`SECRET_NAME` に加えて、URL の検索部分の認可コードや署名（`code`・`X-Amz-Credential`・`X-Amz-Signature`）。 */
const SECRET_PARAM = /token|password|passwd|secret|key|code|credential|signature/i;

/*
 * どの規則も、長い入力で二乗の時間にならないようにする。名前は語の頭からだけ読み（前が名前の字なら当てない）、長さに上限を付ける。
 * 名前に秘密らしい語を含むかは、当てた後で見る。
 */

/** 本文やツールの入力を伏せる。 */
export function redact(text: string): string {
  return (
    text
      // URL の利用者名とパスワード
      .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#@"'`<>]+@/gi, `$1${MASK}@`)
      // ヘッダの形（Authorization: Bearer …）
      .replace(/(?<![A-Za-z0-9_-])(Authorization:[ \t]*)[^\s"'`][^"'`\n]*/gi, `$1${MASK}`)
      // JSON などの形（"Authorization": "Bearer …"）
      .replace(/(["']Authorization["'][ \t]*:[ \t]*["'])[^"'\n]*/gi, `$1${MASK}`)
      // オプション（--token=…、--password …）
      .replace(/(?<![A-Za-z0-9_-])(--?[A-Za-z0-9_-]{1,100})(?![A-Za-z0-9_-])(=|[ \t]+)(?!-|\$\(|`)("[^"]*"|'[^']*'|[^\s"'`;&|()]+)/g, (all, name: string, sep: string) =>
        SECRET_NAME.test(name) ? `${name}${sep}${MASK}` : all,
      )
      // curl などの利用者名とパスワード（-u user:pass、--user=user:pass）
      .replace(/(?<![A-Za-z0-9_-])(-u|--user)(=|[ \t]+)("[^"\n:]*:[^"\n]*"|'[^'\n:]*:[^'\n]*'|[^\s"'`;&|():]+:[^\s"'`;&|()]*)/g, `$1$2${MASK}`)
      // name=value（引用符・&・? の後も。client_secret=…&refresh_token=…、URL の検索部分）
      .replace(/(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{1,100})=(?!\$\(|`)("[^"]*"|'[^']*'|[^\s"'`;&|()#]+)/g, (all, name: string) => (SECRET_PARAM.test(name) ? `${name}=${MASK}` : all))
      // 秘密の形の語
      .replace(/(?<![A-Za-z0-9_-])(?:ghp_|gho_|ghs_|github_pat_|sk-|xox)[^\s"'`;&|()<>,]*/g, MASK)
  );
}

/** Bash のコマンドを伏せる。`redact` に加えて、環境変数の代入の値も伏せる（コマンドの置き換え `$(…)` は残す）。 */
export function redactCommand(command: string): string {
  // `&` の直後は見ない（引用符の中の a=1&b=2 を代入と取り違えない。`&&` の後はふつう空白が入る）
  return redact(command).replace(/(^|[\s;|(])([A-Za-z_][A-Za-z0-9_]*)=(?!\$\(|`|\s|$)("[^"]*"|'[^']*'|[^\s;&|()"']+)/g, `$1$2=${MASK}`);
}
