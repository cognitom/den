// 「アカウント」の画面（レールの「⚙ 設定」のメニューの「アカウント」で、本文の代わりに開く。history.ts の openSettings）。
// 上にヘッダーのバー（「‹」と「アカウント」）、その下に「Claude」の見出しと、den が見張るプロファイルを使っている Claude のアカウントごとの段（見出しはメールアドレスか組織の名前、
// Team なら右端に「Team」）にまとめたカード、「den」の見出しとログアウトの行と添え書きを、カードの盤（Board.tsx）に置く。
// プロファイルの行には、ディレクトリ、使うリポジトリの数、サインインの期限を出し、押すとそのプロファイルの「サインイン」の画面（?signin=<プロファイル>）を重ねる（戻るでこの画面に戻る）。
// 様子は account-data.ts。ログアウトを送っている間は、ログアウトを押せない。
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { withSignin } from "./address.ts";
import { useSignins } from "./account-data.ts";
import { Board, Empty, Failed, Group, Note } from "./Board.tsx";
import { pushOpen } from "./history.ts";
import { DoorIcon, RightIcon, WarnIcon } from "./icons.tsx";
import { type SigninProfile, accountGroups, limitText } from "./settings-model.ts";
import styles from "./AccountView.module.css";

export function AccountView({ onLogout }: { onLogout: () => Promise<void> }) {
  return (
    <Board id="account" title="アカウント" backId="accountBack" testId="account">
      <AccountBody onLogout={onLogout} />
    </Board>
  );
}

function AccountBody({ onLogout }: { onLogout: () => Promise<void> }) {
  const m = useSignins();
  const [busy, setBusy] = useState(false);
  const logout = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onLogout();
    } finally {
      setBusy(false);
    }
  };
  const groups = m.profiles ? accountGroups(m.profiles) : null;
  return (
    <>
      <h2 className={styles.title} id="accountClaude">Claude</h2>
      {/* 読めなかったときは、前に読めた一覧を残さず失敗のカードだけを出す */}
      {m.err ? <Failed text={m.err} onRetry={m.retry} /> : !groups ? <Empty>読み込んでいます…</Empty> : !groups.length ? <Empty>プロファイルがありません</Empty> : groups.map((g) => (
        <section key={g.key} aria-label={g.title} data-account={g.key}>
          <h3 className={styles.head}>
            <span className={styles.name}>{g.title}</span>
            {g.team ? <span className={styles.plan}>Team</span> : null}
          </h3>
          <Group>
            {g.profiles.map((p) => <ProfileRow key={p.profile} p={p} />)}
          </Group>
        </section>
      ))}
      <h2 className={styles.title} id="accountDen">den</h2>
      <Group>
        <AriaButton className={`${styles.row} ${styles.logout}`} id="logout" isDisabled={busy} onPress={logout}>
          <span className={styles.icon} aria-hidden="true"><DoorIcon /></span>
          <span>ログアウト</span>
        </AriaButton>
      </Group>
      <Note id="logoutNote">この端末で den のコンソールを閉じます。人格のセッションは止まりません。もう一度開くときは、パスワードと認証アプリのコードでログインし直します。</Note>
    </>
  );
}

/** プロファイルの行。左にディレクトリと使うリポジトリの数、右に期限と「›」。押すと「サインイン」の画面を重ねる。 */
function ProfileRow({ p }: { p: SigninProfile }) {
  const limit = limitText(p);
  return (
    <AriaButton className={styles.row} data-profile={p.profile} onPress={() => pushOpen(withSignin(location.pathname + location.search, p.profile))}>
      <span className={styles.text}>
        <span className={styles.dir}>{p.profile}</span>
        <span className={styles.repos}>リポジトリ {p.repos}</span>
      </span>
      <span className={styles.limit} data-tone={limit.tone}>
        {limit.tone !== "muted" ? <span className={styles.warn} aria-hidden="true"><WarnIcon /></span> : null}
        {limit.text}
      </span>
      <span className={styles.chev} aria-hidden="true"><RightIcon /></span>
    </AriaButton>
  );
}
