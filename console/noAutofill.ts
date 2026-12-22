/**
 * 探す欄に添える、自動入力の候補を出させない印。
 * 欄は type="search" にして探す欄だと伝え、名の知れたパスワードマネージャーそれぞれが見る「ここは埋めない」の印も付ける。
 */
export const noAutofill = {
  autoComplete: "off",
  "data-1p-ignore": "true", // 1Password
  "data-lpignore": "true", // LastPass
  "data-bwignore": "true", // Bitwarden
  "data-form-type": "other", // Dashlane
} as const;
