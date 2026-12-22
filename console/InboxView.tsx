// 通知の画面（/r/<短縮名>?view=inbox。レールの「通知」）。
// 全人格の答えを待つ質問・承認・連絡を、種類を混ぜて新しい順に 1 列で並べ、その場で答え・承認・取り下げ・片付けられる。
// - 並びはホームのタイムラインと同じ形で、カードの上に人格の名前と時刻の段を置く（timeline.js の buildTimeline。描くのは Timeline.tsx）。
// - 答えた・取り下げた・片付けたカードは、答えを待たなくなるので消える（home-data.ts の useQuestionSend が並びから外す）。
// - 並びは通知の数と同じ問い合わせ（data.ts の useInbox）で、質問のリビジョンが変わったときだけ読み直す。
// - バーの右端の歯車で「通知の設定」を開く。1 列では下からのシート、ペインを並べる幅では真ん中のダイアログにし、右下に「閉じる」を置く（notify.ts）。
// - 読み位置は、1 列と広い形を行き来しても（同じ要素のまま）、ほかの画面から戻っても（覚えておいた位置に戻す）保つ。
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Button as AriaButton } from "react-aria-components";
import { buildTimeline } from "./timeline.js";
import { Button } from "./Button.tsx";
import { Card } from "./Card.tsx";
import type { Inbox } from "./data.ts";
import type { PersonaList } from "./den.ts";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { type Item, people } from "./home-model.ts";
import { ApproveIcon, BellIcon, GearIcon, QuestionIcon, SigninIcon } from "./icons.tsx";
import { type NotifyState, PUSH_KINDS, type PushKind } from "./notify.ts";
import { useRecord } from "./Record.tsx";
import { Head, useShell } from "./Shell.tsx";
import { Switch } from "./Switch.tsx";
import { useTick } from "./tick.ts";
import { HomeContext, type HomeCtx, Timeline, useAsk } from "./Timeline.tsx";
import { toast } from "./Toast.tsx";
import { useMergeStep } from "./work-data.ts";
import styles from "./InboxView.module.css";

/** 種類のスイッチのラベルとアイコン（カードの見出しと同じ）。 */
const KIND_ROW: Record<PushKind, { label: string; icon: ReactNode }> = {
  question: { label: "質問", icon: <QuestionIcon /> },
  approval: { label: "承認", icon: <ApproveIcon /> },
  notice: { label: "連絡", icon: <BellIcon /> },
  account: { label: "アカウント", icon: <SigninIcon /> },
};

/** ほかの画面へ移って戻ったときに戻す、並びの読み位置。 */
let keptTop = 0;

export type InboxViewProps = {
  list: PersonaList | undefined;
  inbox: Inbox;
  /** den につながっているか（つながっていなければ、カードを押せない形にする）。 */
  linked: boolean;
  notify: NotifyState;
};

export function InboxView({ list, inbox, linked, notify }: InboxViewProps) {
  const { layout } = useShell();
  const wide = layout.wide;
  const record = useRecord();
  const personas = list?.personas;
  const who = useMemo(() => people(personas ?? []), [personas]);
  const ask = useAsk(linked);
  const merge = useMergeStep(toast);
  const ctx: HomeCtx = { who, onOpen: record.open, picked: record.at, ask, merge };
  const items = useMemo(() => buildTimeline([], { questions: inbox.items }) as Item[], [inbox.items]);
  // 段の時刻（「n分前」）は、den から届かなくても 30 秒ごとに描き直して進める
  useTick();

  // 読み位置。描いた後に覚えておいた位置へ戻し（並びが届くまでは戻せないので、届いた描画でもう一度）、送るたびに覚える
  const scroller = useRef<HTMLDivElement | null>(null);
  const restored = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || restored.current) return;
    // 空で出したら、覚えておいた位置は捨てる（後から届いたカードを、前に開いたときの位置で出さない）
    if (!items.length) {
      if (inbox.loaded) keptTop = 0;
      return;
    }
    restored.current = true;
    el.scrollTop = keptTop;
  }, [items.length, inbox.loaded]);
  // 開いたときに読めなかったままなら、読み直す（並びは App で 1 度だけ読むので、開き直しても読み直さないため）
  const { failed, refetch } = inbox;
  useEffect(() => {
    if (failed) refetch();
    // 開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  let body: ReactNode;
  if (items.length) body = <Timeline items={items} stamped flush />;
  // 一度読めていれば、読み直している間も空の一言を出す（最後のカードを片付けた後に「読み込んでいます…」を挟まない）
  else if (!inbox.read && !inbox.loaded)
    body = (
      <p className={styles.none} role="status">
        読み込んでいます…
      </p>
    );
  else if (!inbox.read && inbox.failed)
    body = (
      <p className={styles.none} role="alert">
        読み込めませんでした。時間をおいて、もう一度開いてください
      </p>
    );
  else
    body = (
      <p className={styles.none} data-testid="inbox-empty">
        答えを待つ質問・承認・連絡はありません
      </p>
    );

  return (
    <div className={wide ? `${styles.view} ${styles.wide}` : styles.view} data-testid="inbox">
      <Head title="通知" tight testId="inbox-head">
        <AriaButton className={styles.gear} id="notifyBtn" aria-haspopup="dialog" aria-label="通知の設定" onPress={notify.show}>
          <GearIcon />
        </AriaButton>
      </Head>
      <Card shape={wide ? "round" : "top"} scroll className={styles.card} data-testid="inbox-card">
        <div
          ref={scroller}
          className={styles.scroll}
          onScroll={(e) => {
            keptTop = e.currentTarget.scrollTop;
          }}
          data-testid="inbox-list"
        >
          <HomeContext.Provider value={ctx}>{body}</HomeContext.Provider>
        </div>
      </Card>
      <NotifySheet n={notify} wide={wide} />
    </div>
  );
}

/**
 * 「通知の設定」。中身はスイッチの行だけ（一番上に「ブラウザ通知を有効にする」、少し下げて種類ごと）。一番上がオフの間は、種類の行の字を薄くして押せない。
 * 読むまでと、通知を使えないブラウザでは、一番上も押せない。ペインを並べる幅では、右下に「閉じる」。
 */
function NotifySheet({ n, wide }: { n: NotifyState; wide: boolean }) {
  const p = n.push;
  const on = !!p?.on;
  const busy = n.busy;
  return (
    <Dialog isOpen={n.open} onOpenChange={(open) => !open && n.hide()} shape={wide ? "dialog" : "sheet"} title="通知の設定">
      <ul className={styles.rows} data-testid="notify-rows">
        <li className={styles.row} data-testid="notify-row">
          <span className={styles.label}>ブラウザ通知を有効にする</span>
          <Switch
            aria-label="ブラウザ通知を有効にする"
            isSelected={on}
            isDisabled={!p || !p.supported}
            isReadOnly={!!busy}
            className={busy ? styles.wait : undefined}
            onChange={() => void n.toggleMain()}
            id="nfMain"
            data-busy={busy === "main" || (!p && !n.failed) ? "" : undefined}
          />
        </li>
        {PUSH_KINDS.map((kind) => {
          const { label, icon } = KIND_ROW[kind];
          const checked = on && p!.kinds.includes(kind);
          return (
            <li key={kind} className={on ? `${styles.row} ${styles.kind}` : `${styles.row} ${styles.kind} ${styles.off}`} data-testid="notify-row" data-off={on ? undefined : ""}>
              <span className={styles.icon} aria-hidden="true">
                {icon}
              </span>
              <span className={styles.label}>{label}</span>
              <Switch
                aria-label={label}
                isSelected={checked}
                isDisabled={!on}
                isReadOnly={!!busy}
                onChange={() => void n.toggleKind(kind)}
                className={!on ? styles.still : busy ? styles.wait : undefined}
                id={`nfKind-${kind}`}
                data-busy={busy === kind ? "" : undefined}
              />
            </li>
          );
        })}
      </ul>
      {wide ? (
        <div className={styles.close}>
          <DialogActions>
            <Button id="notifyClose" onPress={n.hide}>
              閉じる
            </Button>
          </DialogActions>
        </div>
      ) : null}
    </Dialog>
  );
}
