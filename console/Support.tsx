// サポートの開き方。様子と操作は support-data.ts。
// - SupportDialog: レールの「サポート」で出す紹介のダイアログ。真ん中に出し、後ろを暗くする（1 列も広い幅も同じ。Dialog の幅は 400px）。
// - SupportButton: 保存とバックアップの画面のヘッダーのバーの右端の「🛟 サポート」（高さ 40px、絞り込みのボタンと同じ形）。
import { Heading } from "react-aria-components";
import { Button, ButtonLink } from "./Button.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { ExtIcon, SupportCanIcon } from "./icons.tsx";
import { Spin } from "./Spin.tsx";
import { useSupportCtl } from "./support-data.ts";
import styles from "./Support.module.css";

/** 頼めること（den の support のスキルの「今できること」と同じ並び）。 */
const CAN = [
  { text: "den の環境の診断", icon: "clock" },
  { text: "既存のリポジトリの取り込み", icon: "import" },
  { text: "リポジトリの追加と編集", icon: "folder" },
  { text: "設定のバックアップ", icon: "sync" },
  { text: "コマンドフィルターの調整", icon: "filter" },
] as const;

/**
 * 紹介のダイアログ。見出し「🛟 サポート」、一言、頼めることの一覧、「キャンセル」と「開く ↗」。オンのときだけ、ボタンの段の左端に「オフにする」を出す。
 * 「開く ↗」は session_url へのリンク。オフ（とエラー）のときは、ボタンの上に「今はオフです。…」と添える。
 * session_url がなければ「開く」はボタンにし、押すとオンにして待つ（回るアイコンと「オンにしています…」）。開けなかったら理由と「もう一度」を出す。
 */
export function SupportDialog() {
  const m = useSupportCtl();
  if (!m) return null;
  const failed = m.failed;
  const primary = m.url ? (
    <ButtonLink tone="fill" id="supportGo" href={m.url} onOpen={(aux) => m.linkPressed({ close: !aux })}>
      開く
      <ExtIcon />
    </ButtonLink>
  ) : m.wait ? (
    <Button tone="fill" id="supportGo" className={styles.waiting} isPending>
      <Spin className={styles.spin} />
      オンにしています…
    </Button>
  ) : (
    <Button tone="fill" id="supportGo" onPress={m.startWait}>
      {failed ? "もう一度" : "開く"}
    </Button>
  );
  const off = m.canOff ? (
    <Button tone="text" id="supportTurnOff" isDisabled={m.offLocked} onPress={m.turnOff}>
      オフにする
    </Button>
  ) : undefined;
  return (
    <Dialog isOpen={m.dialog} onOpenChange={(open) => (open ? undefined : m.close())} width={400} id="supportDlg" aria-label="サポート">
      <div className={styles.body}>
        <Heading slot="title" className={styles.title} id="supportTitle">
          <span className={styles.emoji} aria-hidden="true">
            🛟
          </span>
          サポート
        </Heading>
        <p className={styles.lead} id="supportLead">
          den の困りごとを手伝う人格です。Claude のアプリで話します。
        </p>
        <p className={styles.can} id="supportCan">
          頼めること
        </p>
        <ul className={styles.list} aria-labelledby="supportCan">
          {CAN.map((c) => (
            <li key={c.text}>
              <span className={styles.icon}>
                <SupportCanIcon kind={c.icon} />
              </span>
              {c.text}
            </li>
          ))}
        </ul>
        {m.off && !failed ? (
          <p className={styles.note} id="supportOff">
            今はオフです。「開く」を押すと、オンにしながら開きます。
          </p>
        ) : null}
        {failed ? (
          <p className={styles.fail} id="supportFail" role="alert">
            {failed}
          </p>
        ) : null}
        <DialogActions start={off}>
          <Button id="supportCancel" onPress={m.close}>
            キャンセル
          </Button>
          {primary}
        </DialogActions>
      </div>
    </Dialog>
  );
}

/**
 * ヘッダーのバーの右端の「🛟 サポート」。session_url へのリンクにし、押したらダイアログを出さずにすぐ開く（オフなら同時に turn_on）。
 * turn_on を送っている間は、回るアイコンと「オンにしています…」にする。session_url がなければボタンにし、押すとダイアログを開いて待つ形にする。サポートが一覧になければ出さない。
 */
export function SupportButton() {
  const m = useSupportCtl();
  if (!m || !m.has) return null;
  const body = m.busy ? (
    <>
      <Spin className={styles.spin} />
      <span>オンにしています…</span>
    </>
  ) : (
    <>
      <span className={styles.emoji} aria-hidden="true">
        🛟
      </span>
      <span>サポート</span>
    </>
  );
  return m.url ? (
    <a className={styles.pick} id="supportOpen" href={m.url} target="_blank" rel="noopener" aria-busy={m.busy || undefined} onClick={() => m.linkPressed()} onAuxClick={(e) => e.button === 1 && m.linkPressed({ close: false })}>
      {body}
    </a>
  ) : (
    <button type="button" className={styles.pick} id="supportOpen" aria-haspopup="dialog" aria-busy={m.busy || undefined} onClick={() => m.open({ start: true })}>
      {body}
    </button>
  );
}
