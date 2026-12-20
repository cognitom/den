// 保存とバックアップの画面（レールの「⚙ 設定」のメニューの「保存とバックアップ」で、本文の代わりに開く。history.ts の openSettings）。
// 上にヘッダーのバー（「‹」と「保存とバックアップ」、右端に「🛟 サポート」。Support.tsx）、その下に「ローカル」（保存先）と「GitHub」（GitHub にバックアップ・バックアップ先・公開範囲・最後のバックアップ）の段を、カードの盤（Board.tsx）に置く。
// 様子と操作は store-data.ts（App が 1 回だけ作り、画面を閉じても ON/OFF を替え続ける）。
import type { FormEvent } from "react";
import { Input } from "react-aria-components";
import { Board, Empty, Failed, Group, Note, Row, Sec, boardStyles } from "./Board.tsx";
import { CheckIcon, ClockIcon, FolderIcon, GlobeIcon, LockIcon, SyncIcon, TagIcon } from "./icons.tsx";
import { Spin } from "./Spin.tsx";
import type { Backup } from "./store-data.ts";
import { DEFAULT_NAME, draftOf, lastSync, sameRemote, storeHint, syncing } from "./settings-model.ts";
import { SupportButton } from "./Support.tsx";
import { Switch } from "./Switch.tsx";
import styles from "./StoreView.module.css";

export function StoreView({ m }: { m: Backup }) {
  return (
    <Board id="store" title="保存とバックアップ" backId="storeBack" testId="store" end={<SupportButton />}>
      <StoreBody m={m} />
    </Board>
  );
}

function StoreBody({ m }: { m: Backup }) {
  const c = m.canon;
  const err = m.err && !m.loading ? <Failed text={m.err} onRetry={m.retry} /> : null;
  if (!c) return err ?? <Empty>読み込んでいます…</Empty>;
  const busy = m.busy;
  const on = busy ? busy.on : syncing(c);
  const editable = !on && !busy;
  const draft = busy ? busy.repo : draftOf(c, m.draft);
  const fail = m.fail;
  const remote = c.remote;
  const showState = !!remote && !busy;
  const last = showState ? lastSync(c.push) : null;
  const pub = c.visibility === "public";
  const notes = [];
  if (showState && c.push?.state === "pending" && c.push.error) notes.push(<Note key="push" id="storePushErr" tone="warn">{c.push.error}</Note>);
  if (showState && pub) notes.push(<Note key="pub" id="storePublic" tone="warn">このリポジトリは公開になっています。コマンドフィルターやメモリが誰でも読めます。GitHub で非公開に戻してください。</Note>);
  if (editable && !fail) notes.push(<Note key="hint" id="storeHint">{storeHint(c, draft)}</Note>);
  // 断られた理由と回るアイコンは、バックアップ先の行の下に置く。カードの外に出すので、その下の公開範囲と最後のバックアップは別のカードにする
  const between = (
    <>
      {fail ? <Note id="storeFail" tone="err" role="alert">{fail}</Note> : null}
      {busy ? (
        <Note id="storeBusy" tone="busy" role="status">
          <Spin className={boardStyles.spin} />
          {!busy.on ? "バックアップを止めています" : busy.connect ? `${busy.repo} をつないでいます` : `${busy.repo} に送っています`}
        </Note>
      ) : null}
    </>
  );
  const split = !!(fail || busy);
  const tail = showState ? (
    <>
      <Row id="storeVis" icon={pub ? <GlobeIcon /> : <LockIcon />} name="公開範囲" tone={pub ? "warn" : c.visibility ? undefined : "muted"}>
        {c.visibility === "private" ? "非公開" : pub ? "公開" : "分かりません"}
      </Row>
      <Row id="storeLast" icon={<ClockIcon />} name="最後のバックアップ" sub={last!.sub}>
        <span className={styles.last}>
          {last!.ok ? (
            <span className={styles.ok} role="img" aria-label="送れています">
              <CheckIcon />
            </span>
          ) : null}
          {last!.value}
        </span>
      </Row>
    </>
  ) : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.submit();
  };
  const other = !!remote && !sameRemote(c, draft);
  return (
    <>
      {err}
      <Sec id="storeLocal">ローカル</Sec>
      <Group>
        <Row id="storeDir" icon={<FolderIcon />} name="保存先">
          <span className={boardStyles.mono}>{c.dir ?? "—"}</span>
        </Row>
      </Group>
      <Sec id="storeGitHub">GitHub</Sec>
      <Group>
        <Row id="storeSyncRow" icon={<SyncIcon />} name="GitHub にバックアップ" nameId="storeSyncLabel">
          <Switch
            id="storeSync"
            aria-labelledby="storeSyncLabel"
            isSelected={on}
            isDisabled={!!busy || !m.ready}
            onChange={m.flip}
            data-busy={busy || !m.ready ? "" : undefined}
          />
        </Row>
        {editable ? (
          <form className={fail ? `${styles.edit} ${styles.bad}` : styles.edit} id="storeRepoForm" noValidate onSubmit={submit}>
            <Row icon={<TagIcon tag="github" />} name={<label htmlFor="storeRepo">バックアップ先</label>} fill>
              <Input
                id="storeRepo"
                className={`${styles.input} ${boardStyles.mono}`}
                type="text"
                value={draft}
                placeholder={`owner/${DEFAULT_NAME}`}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck="false"
                aria-invalid={fail ? true : undefined}
                aria-describedby={fail ? "storeFail" : other ? "storeHint" : undefined}
                onChange={(e) => m.setDraft(e.currentTarget.value)}
              />
            </Row>
          </form>
        ) : (
          <Row id="storeRepoRow" icon={<TagIcon tag="github" />} name="バックアップ先">
            <span className={boardStyles.mono} id="storeRepoText">{draft}</span>
          </Row>
        )}
        {split ? null : tail}
      </Group>
      {between}
      {split && tail ? <Group>{tail}</Group> : null}
      {notes}
    </>
  );
}
