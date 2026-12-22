// 人格から利用者への質問・承認・連絡のカード。
// 種類は地の色と見出しで分ける（質問は --q-wait、承認は --q-ok、連絡は --q-note。答え済みと取り下げは --fill）。
// - 質問（答えを待つ）: 見出し「質問 #q12」（右端に ✕）、問い、番号付きの選択肢（押すとすぐ答える）、「チャットで答える ↗」
// - 承認（答えを待つ）: 見出し「承認 #q12」（右端に ✕）、問い、下の段の左に「チャットで答える ↗」、右に幅の広い「承認」（選択肢の 1 つ目で答える）
// - 連絡（答えを待つ）: 見出し「連絡」（右端に ✕）と文だけ
// - 答え済み: 見出しに「・答え済み」（承認は「・承認済み」）、薄い問い、選んだ選択肢（承認は番号なし）か「チャットで答えた」と要約
// - 取り下げ: 「・取り下げ」と理由。利用者が片付けた連絡は「・片付け済み」で、理由は出さない
// 質問と承認は、✕ を押すと「取り下げる」に広げ、それを押すと取り下げる（onDismiss）。広げている間にその外を押したら ✕ に戻す（送っている間は戻さない）。
// 連絡は、✕ を押すとすぐ片付ける（onDismiss）。onDismiss を渡さなければ ✕ を出さない。
// - アカウント（den の通知。Claude のサインインが切れそうか切れた）: 見出し「アカウント」（右端に ✕）、文、「サインインの画面を開く」（onSignin。押すと「サインイン」の画面へ移るだけ）。
//   地と ✕ は連絡と同じ。onSignin を渡さなければ「サインインの画面を開く」を出さない
import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { ApproveIcon, BellIcon, CheckIcon, CloseIcon, ExtIcon, QuestionIcon, SigninIcon } from "./icons.tsx";
import styles from "./QuestionCard.module.css";

export type QuestionKind = "question" | "approval" | "notice" | "account";

/** カードに出す質問（list_questions の 1 件）。kind がなければ質問として出す。 */
export type QuestionCardData = {
  id: string;
  kind?: QuestionKind;
  state: "waiting" | "answered" | "withdrawn";
  text: string;
  choices?: string[];
  /** 人格が勧める選択肢（1 始まりの番号）。 */
  recommend?: number;
  /** 選択肢で答えた（choice）か、チャットで答えた要約（text）。 */
  answer?: { choice?: string; text?: string };
  /** 取り下げの理由。 */
  reason?: string;
};

const KIND_LABEL: Record<QuestionKind, string> = { question: "質問", approval: "承認", notice: "連絡", account: "アカウント" };
const KIND_ICON = { question: QuestionIcon, approval: ApproveIcon, notice: BellIcon, account: SigninIcon };
/** 答えるものがない種類（連絡とアカウント）。✕ ですぐ片付け、見出しに番号を出さない。 */
const isNotice = (kind: QuestionKind) => kind === "notice" || kind === "account";
/** コンソールから取り下げたときの理由（den の USER_WITHDRAWN_REASON）。 */
export const USER_WITHDRAWN = "利用者が取り下げた";

export type QuestionCardProps = {
  q: QuestionCardData;
  /** 人格のセッションの URL（「チャットで答える ↗」の行き先）。なければ押せない形にする。 */
  chatUrl?: string | null;
  /** 押せない（ほかのカードの答えを送っている間と、den につながっていない間）。 */
  isDisabled?: boolean;
  /** このカードの答えか取り下げを送っている。 */
  isBusy?: boolean;
  /** 選択肢か「承認」を押した（n は 1 始まりの選択肢の番号）。 */
  onAnswer?: (n: number) => void;
  /** 質問・承認の「取り下げる」か、連絡の ✕（片付ける）を押した。 */
  onDismiss?: () => void;
  /** 「チャットで答える」を押した（リンクはそのまま開く。#q12 をコピーするなど）。 */
  onChat?: () => void;
  /** アカウントの「サインインの画面を開く」を押した。 */
  onSignin?: () => void;
  /** 広げた「取り下げる」の初めの形（部品の一覧で見せる）。 */
  defaultDismissing?: boolean;
};

export function QuestionCard({ q, chatUrl = null, isDisabled = false, isBusy = false, onAnswer, onDismiss, onChat, onSignin, defaultDismissing = false }: QuestionCardProps) {
  const kind: QuestionKind = q.kind && q.kind in KIND_LABEL ? q.kind : "question";
  const waiting = q.state === "waiting";
  const cleared = isNotice(kind) && q.reason === USER_WITHDRAWN;
  const st = q.state === "answered" ? (kind === "approval" ? "・承認済み" : "・答え済み") : q.state === "withdrawn" ? (cleared ? "・片付け済み" : "・取り下げ") : "";
  // 連絡とアカウントは答えないので、チャットで指す番号を見出しに出さない
  const title = isNotice(kind) ? KIND_LABEL[kind] : `${KIND_LABEL[kind]} ${q.id}`;
  const Icon = KIND_ICON[kind];
  // 送っているカードは押せる形のまま待ち（isPending）、ほかの押せないときは薄くする（isDisabled）
  const press = { isPending: isBusy, isDisabled: isDisabled && !isBusy };

  let body = null;
  if (waiting && kind === "account") {
    body = onSignin ? (
      <div className={`${styles.foot} ${styles.okfoot} ${styles.signfoot}`}>
        <Button className={`${styles.ok} ${styles.signin}`} isDisabled={press.isDisabled || press.isPending} onPress={onSignin}>
          サインインの画面を開く
        </Button>
      </div>
    ) : null;
  } else if (waiting) body = kind === "notice" ? null : kind === "approval" ? <Approve q={q} chatUrl={chatUrl} press={press} onAnswer={onAnswer} onChat={onChat} /> : (
    <>
      <Choices q={q} press={press} onAnswer={onAnswer} />
      <div className={styles.foot}>
        <Chat url={chatUrl} onChat={onChat} />
      </div>
    </>
  );
  else if (q.state === "answered") body = <Answer q={q} kind={kind} />;
  else if (q.reason && !cleared) body = <p className={styles.why}>{`取り下げ: ${q.reason}`}</p>;

  return (
    <div className={styles.q} data-kind={kind} data-state={waiting ? "wait" : "done"} data-qid={q.id}>
      <div className={styles.head}>
        <Icon />
        <span>
          {title}
          {st ? <span className={styles.st}>{st}</span> : null}
        </span>
        {!waiting ? null : isNotice(kind) ? (
          // 片付ける先（onDismiss）がなければ、押しても何も起きない ✕ は出さない
          onDismiss ? <Close name={`${KIND_LABEL[kind]}を片付ける`} word="片付ける" press={press} onPress={onDismiss} /> : null
        ) : (
          <Dismiss name={`${KIND_LABEL[kind]} ${q.id} を取り下げる`} press={press} onDismiss={onDismiss} defaultOpen={defaultDismissing} />
        )}
      </div>
      <p className={styles.text}>{q.text}</p>
      {body}
    </div>
  );
}

type Press = { isPending: boolean; isDisabled: boolean };

/** 番号付きの選択肢。勧める選択肢は --accent の枠で囲み、文の上に「おすすめ」を出す（読み上げは文の後に「（おすすめ）」）。 */
function Choices({ q, press, onAnswer }: { q: QuestionCardData; press: Press; onAnswer?: (n: number) => void }) {
  const choices = (q.choices ?? []).filter((c) => typeof c === "string");
  if (!choices.length) return null;
  const rec = Number.isSafeInteger(q.recommend) && q.recommend! >= 1 && q.recommend! <= choices.length ? q.recommend : null;
  return (
    <div className={styles.choices}>
      {choices.map((c, i) => {
        const r = i + 1 === rec;
        return (
          <Button key={i} className={styles.choice} data-rec={r || undefined} aria-label={r ? `${i + 1}. ${c}（おすすめ）` : undefined} {...press} onPress={() => onAnswer?.(i + 1)}>
            <span className={styles.n}>{`${i + 1}.`}</span>
            <span>
              {r ? (
                <span className={styles.cap} aria-hidden="true">
                  おすすめ
                </span>
              ) : null}
              {c}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

/** 承認のカードの下の段。左に「チャットで答える ↗」、右に幅の広い「承認」。 */
function Approve({ q, chatUrl, press, onAnswer, onChat }: { q: QuestionCardData; chatUrl: string | null; press: Press; onAnswer?: (n: number) => void; onChat?: () => void }) {
  return (
    <div className={`${styles.foot} ${styles.okfoot}`}>
      <Chat url={chatUrl} onChat={onChat} />
      <Button className={styles.ok} aria-label={`承認 ${q.id} を承認する`} {...press} onPress={() => onAnswer?.(1)}>
        承認
      </Button>
    </div>
  );
}

/** 「チャットで答える ↗」。人格のセッションの URL がなければ押せない形にする。 */
function Chat({ url, onChat }: { url: string | null; onChat?: () => void }) {
  const body = (
    <>
      <span>チャットで答える</span>
      <ExtIcon />
    </>
  );
  return url ? (
    <a className={styles.chat} href={url} target="_blank" rel="noopener" onClick={() => onChat?.()}>
      {body}
    </a>
  ) : (
    <Button className={styles.chat} isDisabled>
      {body}
    </Button>
  );
}

/** 見出しの右端の ✕。name は読み上げの名前、word は ✕ に添える説明の文。送っている間は選択肢と同じく押せる形のまま待つ（薄くしない）。 */
function Close({ name, word, press, onPress }: { name: string; word: string; press: Press; onPress: () => void }) {
  return (
    <Button className={styles.x} aria-label={name} {...press} onPress={onPress}>
      <span title={word}>
        <CloseIcon />
      </span>
    </Button>
  );
}

/** 質問・承認の ✕。押すと「取り下げる」に広げ、押したフォーカスを広げたボタンへ移す。広げている間に外を押したら ✕ に戻す。 */
function Dismiss({ name, press, onDismiss, defaultOpen }: { name: string; press: Press; onDismiss?: () => void; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const go = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!open) return;
    if (moved.current) go.current?.focus();
    moved.current = false;
    const outside = (e: PointerEvent) => {
      if (press.isPending) return;
      if (!go.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open, press.isPending]);
  if (open) {
    return (
      <Button ref={go} className={styles.withdraw} aria-label={name} {...press} onPress={() => onDismiss?.()}>
        取り下げる
      </Button>
    );
  }
  return (
    <Close
      name={`${name}…`}
      word="取り下げる"
      press={press}
      onPress={() => {
        moved.current = true;
        setOpen(true);
      }}
    />
  );
}

/** 答え。チャットで答えたなら「チャットで答えた」と要約、選択肢で答えたなら選んだ選択肢だけを番号付きで（承認は番号なし）。 */
function Answer({ q, kind }: { q: QuestionCardData; kind: QuestionKind }) {
  const a = q.answer ?? {};
  if (typeof a.text === "string" && a.text) {
    return (
      <div className={styles.ans}>
        <CheckIcon />
        <span>
          チャットで答えた<small>{a.text}</small>
        </span>
      </div>
    );
  }
  if (typeof a.choice !== "string") return null;
  const n = (q.choices ?? []).indexOf(a.choice);
  const numbered = n >= 0 && kind !== "approval";
  return (
    <div className={styles.ans}>
      <CheckIcon />
      {numbered ? <span className={styles.n}>{`${n + 1}.`}</span> : null}
      <span>{a.choice}</span>
    </div>
  );
}
