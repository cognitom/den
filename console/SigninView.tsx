// 「サインイン」の画面。Claude のプロファイル 1 つにサインインし直す（#1409）。アカウントの通知のカードの「サインインの画面を開く」と、その通知のブラウザ通知から開く（?signin=<プロファイル>）。
// 上にヘッダーのバー（「‹」と「サインイン」）、その下の真ん中に丸いアイコンと見出し「Claude にサインインし直す」、プロファイルを添えた一文、手順のカードを置き、
// 下にその段の操作のボタンを置く。手順は ① 承認の画面を開く ② Claude の画面で「承認」を押す ③ 出てきたコードを貼り付ける（承認の画面から戻ってきたら出す）。
// 済んだら「サインインしました」と新しい期限と「閉じる」、失敗したら「サインインできませんでした」と、わけ（den が分かるとき）とプロファイルの今の様子と、
// 始めと同じ「承認の画面を開く」を出す。den のアプリの中では、承認の後にアプリが den へ戻すので、③ は出さない。動きは signin-data.ts。
import { type ReactNode, useLayoutEffect } from "react";
import { Button as AriaButton, Form } from "react-aria-components";
import { withSignin } from "./address.ts";
import { boardStyles } from "./Board.tsx";
import { Button, ButtonLink } from "./Button.tsx";
import { replace } from "./history.ts";
import { CheckIcon, ExtIcon, LeftIcon, SigninIcon, WarnIcon } from "./icons.tsx";
import { Head } from "./Shell.tsx";
import { type Signin, type SigninState, useSignin } from "./signin-data.ts";
import { Spin } from "./Spin.tsx";
import { TextField } from "./TextField.tsx";
import styles from "./SigninView.module.css";

/** 日付（M/D）。 */
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** 画面を閉じる。カードから開いて積んだ項目なら戻り、ブラウザ通知から開いたならアドレスから外す。 */
export function closeSignin(): void {
  if ((history.state as { back?: boolean } | null)?.back === true) history.back();
  else replace(withSignin(location.pathname + location.search, null));
}

const Profile = ({ profile }: { profile: string }) => <code className={styles.profile}>{profile}</code>;

/** 見出しの下の一文。知らせている段階で替える。 */
function lead(s: Signin | null, profile: string): ReactNode {
  if (s?.stage === "expired") return <><Profile profile={profile} /> のサインインが切れました。</>;
  if (s?.stage === "soon" && s.stage_expires_at !== null) return <><Profile profile={profile} /> のサインインが {dayOf(s.stage_expires_at)} に切れます。</>;
  return <><Profile profile={profile} /> にサインインし直します。</>;
}

/** 失敗したときの、プロファイルの今の様子。切れそうなだけならその日付、ほかは切れたまま。 */
function still(s: Signin, profile: string): ReactNode {
  if (s.stage === "soon" && s.stage_expires_at !== null) return <><Profile profile={profile} /> のサインインは {dayOf(s.stage_expires_at)} に切れます。</>;
  return <><Profile profile={profile} /> はまだ切れたままです。</>;
}

/** 手順の 1 行。at は済んだ・今・まだ（丸の印と字の濃さを替える）。 */
function Step({ n, at, children, below }: { n: number; at: "done" | "now" | "next"; children: ReactNode; below?: ReactNode }) {
  return (
    <li className={styles.step} data-at={at}>
      <span className={styles.mark} aria-hidden="true">{at === "done" ? <CheckIcon /> : n}</span>
      <div className={styles.stepBody}>
        <span className={styles.stepText}>{children}</span>
        {below}
      </div>
    </li>
  );
}

export function SigninView({ profile, onToast }: { profile: string; onToast: (text: string) => void }) {
  const m = useSignin(profile, onToast);
  // 開いたら「‹」にフォーカスする
  useLayoutEffect(() => {
    document.getElementById("signinBack")?.focus({ preventScroll: true });
  }, []);
  const back = (
    <AriaButton className={boardStyles.back} id="signinBack" aria-label="戻る" onPress={closeSignin}>
      <LeftIcon />
    </AriaButton>
  );
  return (
    <div className={boardStyles.view} id="signin" data-testid="signin" data-state={m.s?.state ?? (m.failed ? "error" : "loading")}>
      <Head title="サインイン" lead={back} edge testId="signin-head" />
      <div className={`${boardStyles.body} ${styles.body}`} id="signinBody">
        <Body m={m} profile={profile} />
      </div>
    </div>
  );
}

function Body({ m, profile }: { m: SigninState; profile: string }) {
  if (m.failed) {
    return (
      <Top icon={<WarnIcon />} tone="warn" title="サインインの様子を読み込めませんでした" lead={m.failed}>
        <Actions bottom><Button tone="fill" className={styles.wide} onPress={m.retry}>読み込み直す</Button></Actions>
      </Top>
    );
  }
  const s = m.s;
  if (!s) return <p className={styles.loading}><Spin />読み込み中</p>;
  if (s.state === "done") {
    return (
      <Top icon={<CheckIcon />} tone="ok" title="サインインしました" lead={s.expires_at !== null ? <><Profile profile={profile} /> は {dayOf(s.expires_at)} まで使えます。</> : <><Profile profile={profile} /> を使えます。</>}>
        <Actions bottom><Button className={`${styles.wide} ${styles.close}`} onPress={closeSignin}>閉じる</Button></Actions>
      </Top>
    );
  }
  if (s.state === "failed") {
    // den が分かる理由の 1 文を前に置き、プロファイルの今の様子を書く。やり直すと手順の 1 段目からなので、ボタンは始めと同じ
    return (
      <Top icon={<WarnIcon />} tone="warn" title="サインインできませんでした" lead={<>{s.error}{still(s, profile)}</>}>
        <Actions bottom>
          <Button tone="fill" className={styles.wide} isPending={m.busy === "start"} onPress={() => void m.open()}>
            承認の画面を開く<ExtIcon />
          </Button>
        </Actions>
      </Top>
    );
  }
  // 始め（idle・starting）・承認を待つ（waiting）・コードを確かめる（checking）
  // アプリの中では、開いたら始めておくので、アプリに渡すまでは ① を「今」の段にする
  const opened = s.state === "checking" || (s.state === "waiting" && (!m.app || m.handed));
  const paste = (opened && m.back) || s.state === "checking";
  const checking = s.state === "checking";
  // アプリの中では、開き直すときもアプリに渡す（押したその場で、そのタブのまま移る）
  const reopen = m.app ? (
    <Button className={styles.wide} onPress={() => void m.open()}>承認の画面を開き直す<ExtIcon /></Button>
  ) : s.url ? (
    paste ? (
      <a className={styles.reopen} href={s.url} target="_blank" rel="noopener noreferrer">承認の画面を開き直す</a>
    ) : (
      <ButtonLink href={s.url} className={styles.wide}>承認の画面を開き直す<ExtIcon /></ButtonLink>
    )
  ) : null;
  return (
    <Top icon={<SigninIcon />} tone="accent" title="Claude にサインインし直す" lead={lead(s, profile)}>
      <Form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void m.send();
        }}
      >
        <ol className={styles.steps}>
          <Step n={1} at={opened ? "done" : "now"}>承認の画面を開く</Step>
          <Step n={2} at={paste ? "done" : opened ? "now" : "next"} below={opened && !paste ? <span className={styles.wait}><Spin />{m.app ? "承認すると、ここへ戻ります" : "承認を待っています"}</span> : null}>
            Claude の画面で「承認」を押す
          </Step>
          {paste ? (
            <Step
              n={3}
              at="now"
              below={
                <TextField
                  aria-label="コード"
                  className={styles.code}
                  value={m.draft}
                  onChange={m.edit}
                  isDisabled={checking}
                  isInvalid={m.bad}
                  errorMessage="承認の画面に出たコードをそのまま貼り付けてください"
                  noAutofill
                  spellCheck="false"
                  placeholder="コード"
                />
              }
            >
              出てきたコードを貼り付ける
            </Step>
          ) : null}
        </ol>
        <Actions>
          {paste ? (
            <>
              <Button type="submit" tone="fill" className={styles.wide} isPending={checking || m.busy === "code"} isDisabled={m.draft.trim() === ""}>
                {checking ? <><Spin />確かめています</> : "サインインする"}
              </Button>
              {reopen}
            </>
          ) : opened ? (
            reopen
          ) : (
            <Button tone="fill" className={styles.wide} isPending={m.busy === "start" || s.state === "starting"} onPress={() => void m.open()}>
              承認の画面を開く<ExtIcon />
            </Button>
          )}
        </Actions>
      </Form>
    </Top>
  );
}

/** 上の丸いアイコンと見出しと一文。children はその下に置くもの。 */
function Top({ icon, tone, title, lead, children }: { icon: ReactNode; tone: "accent" | "ok" | "warn"; title: string; lead: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.top}>
      <span className={styles.badge} data-tone={tone} aria-hidden="true">{icon}</span>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.lead}>{lead}</p>
      {children}
    </div>
  );
}

/** 操作のボタン。bottom は手順のカードのない形（済んだ・失敗・読み込めない）で、Top の下に寄せて横いっぱいにする。 */
const Actions = ({ bottom = false, children }: { bottom?: boolean; children: ReactNode }) => (
  <div className={bottom ? `${styles.actions} ${styles.bottom}` : styles.actions}>{children}</div>
);
