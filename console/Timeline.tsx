// ホームのタイムライン。全リポジトリの人格の記録と質問のカードを、人格ごとの段、吹き出し、記録の行にして、新しいものを上に並べる。
// 並びは home-model.ts の timelineItems（timeline.js の buildTimeline）が決める。ここでは描くだけ。
// 記録の行と吹き出しを押すと、記録の詳細を開く（onOpen。Record.tsx）。詳細に出している行と吹き出しには色を付ける（picked）。
import { type ReactNode, createContext, useContext } from "react";
import { LIAISON_NAME, isLiaison, isMessageBody } from "./timeline.js";
import { actLabel } from "./talk-kinds.js";
import { isReturned, RETURNED_TEXT } from "./apply.js";
import { Bubble, Dots } from "./Bubble.tsx";
import { type RecordAt, withSignin } from "./address.ts";
import { pushOpen } from "./history.ts";
import type { FullQuestion, Merge, Rec } from "./den.ts";
import { QUESTION_LOCK, type QuestionSend, notLinked, questionLocks, useQuestionBusy, useQuestionSend } from "./home-data.ts";
import { type Item, type People, type Who, knownTags, lineStamp, sendFailed, sepStamp } from "./home-model.ts";
import { toast } from "./Toast.tsx";
import { TagIcon } from "./icons.tsx";
import { ExtLink, Linked, PersonaLink } from "./Linked.tsx";
import { QuestionCard, type QuestionCardData } from "./QuestionCard.tsx";
import { RecordRow } from "./RecordRow.tsx";
import styles from "./Timeline.module.css";

/** タイムラインと issue の列が使うもの。who は人格の名前の引き方、onOpen は記録の詳細を開く、picked は詳細に出している記録、ask は質問のカードの操作。 */
export type HomeCtx = {
  who: People;
  onOpen: (id: string, seq: number) => void;
  picked: RecordAt | null;
  ask: {
    /** 答えか取り下げを送っている質問の id。 */
    busy: string | null;
    /** den につながっているか（つながっていなければ押せない形にする）。 */
    linked: boolean;
    answer: (q: FullQuestion, n: number) => void;
    dismiss: (q: FullQuestion) => void;
    chat: (q: FullQuestion) => void;
  };
  /** issue の列のマージ権のスイッチ。送っている間の値（人格の id ごと）と、足す・外す（work-data.ts の useMergeStep）。 */
  merge: { sending: Record<string, Merge>; step: (id: string, now: Merge, n: number, add: boolean) => void };
};
export const HomeContext = createContext<HomeCtx | null>(null);
export function useHome(): HomeCtx {
  const c = useContext(HomeContext);
  if (!c) throw new Error("HomeContext がありません");
  return c;
}

/**
 * 質問のカードの操作（答え・取り下げ・チャットで答える）。送っている間は、どの画面のカードも押せない形にする。ホームのタイムラインと担当の列と通知の画面が使う。
 * 送る前に questionLocks を掛けるので、素早く 2 度押しても 1 回だけ送る。linked は den につながっているか（つながっていなければ送らずに知らせる）。
 */
export function useAsk(linked: boolean): HomeCtx["ask"] {
  const send = useQuestionSend((error, s) => toast(sendFailed(error as { code?: string; message?: string }, s.what)));
  const busy = useQuestionBusy();
  const kindWord = (q: FullQuestion, dismiss: boolean) => (dismiss ? (q.kind === "notice" || q.kind === "account" ? "片付け" : "取り下げ") : q.kind === "approval" ? "承認" : "答え");
  const sendOne = (s: QuestionSend) => {
    if (!questionLocks.take(QUESTION_LOCK)) return;
    send.mutate(s);
  };
  return {
    busy,
    linked,
    answer: (q, n) => {
      if (questionLocks.has(QUESTION_LOCK)) return;
      if (!linked) return void toast(notLinked(kindWord(q, false)));
      sendOne({ id: q.id, what: kindWord(q, false), type: "answer", choice: n });
    },
    dismiss: (q) => {
      if (questionLocks.has(QUESTION_LOCK)) return;
      if (!linked) return void toast(notLinked(kindWord(q, true)));
      sendOne({ id: q.id, what: kindWord(q, true), type: "dismiss" });
    },
    chat: (q) => {
      // リンクはそのまま開き、`#q12 ` をクリップボードにコピーして知らせる（コピーできなくてもリンクは開く）
      const text = `${q.id} `;
      const done = () => toast(`${q.id} をコピーしました`);
      const failed = () => toast(`${q.id} をコピーできませんでした`);
      try {
        navigator.clipboard.writeText(text).then(done, failed);
      } catch {
        failed();
      }
    },
  };
}

/** 絵文字（リポジトリと全体の記録は家のアイコン）。 */
export const Emoji = ({ w }: { w: Who }) => <>{w.shared ? <TagIcon tag="den" /> : w.emoji}</>;

/** 記録の詳細を開ける記録か（その人格の、その記録）。リポジトリの記録はそのリポジトリのメインのもの。repo は記録が repo を持たないときのリポジトリ（issue の列のリポジトリ）。全体の記録と、一覧にいない人格の記録は開かない。 */
export function openOf(e: Rec, who: People, repo?: string | null): { id: string; seq: number } | null {
  const id = e.scope === "repo" || e.scope === "den" ? who.refPersona(e, repo) : e.persona ?? null;
  return id && who.byId(id) && Number.isSafeInteger(e.seq) ? { id, seq: e.seq } : null;
}

/** 開ける記録 t が、詳細に出している記録か。 */
export const isPicked = (t: { id: string; seq: number } | null, picked: RecordAt | null) => !!t && !!picked && t.id === picked.id && t.seq === picked.seq;

/** 要約を待っているメッセージ本体の記録か（要約がまだない）。 */
export const digestPending = (e: Rec) => typeof e.digest !== "string" && isMessageBody(e);

/** 吹き出しと issue の列の投稿の文。要約があれば要約、メッセージ本体の記録で要約がまだなければ点 3 つの明滅、ほかは記録の文。 */
export function Digest({ e, who }: { e: Rec; who: People }) {
  if (typeof e.digest === "string") return <Linked text={e.digest} persona={who.refPersona(e)} who={who} />;
  if (digestPending(e)) return <Dots />;
  return <Linked text={e.text ?? ""} persona={who.refPersona(e)} who={who} />;
}

/** パスの記録の文（Edit・NotebookEdit・Write）。 */
const PATH_EVENT = /^(.+?)( (?:を編集した|に書き込んだ)(?:（失敗）)?)$/s;
const PATH_TOOLS = new Set(["Edit", "NotebookEdit", "Write"]);

/** 記録の 1 行。連絡係から届いたメッセージは「🦜 連絡係から」と要約の 1 行。押すと記録の詳細を開く。count は続けて起きた同じ記録をまとめた数（担当の列）。 */
export function EventRow({ e, count }: { e: Rec; count?: number }) {
  const { who, onOpen, picked: at } = useHome();
  const t = openOf(e, who);
  const onPress = t ? () => onOpen(t.id, t.seq) : undefined;
  const picked = isPicked(t, at);
  const persona = who.refPersona(e);
  const ext = (cls: string) => <ExtLink target={who.extTarget(e, persona)} className={cls} />;
  if (isLiaison(e)) {
    return <RecordRow text={<>{`${LIAISON_NAME}から`} <Digest e={e} who={who} /></>} count={count} picked={picked} onPress={onPress} ext={ext} />;
  }
  const tags = knownTags(e);
  const subagent = typeof e.agent === "string";
  if (isReturned(e)) {
    const text = <>{`${RETURNED_TEXT}: `}{typeof e.summary === "string" ? <Linked text={e.summary} persona={persona} who={who} /> : <Dots />}</>;
    return <RecordRow tags={tags} subagent={subagent} text={text} count={count} picked={picked} onPress={onPress} ext={ext} />;
  }
  const m = e.kind === "tool" && PATH_TOOLS.has(e.tool ?? "") && typeof e.text === "string" ? PATH_EVENT.exec(e.text) : null;
  if (m) return <RecordRow tags={tags} subagent={subagent} path={{ path: m[1]!, verb: m[2]! }} count={count} picked={picked} onPress={onPress} ext={ext} />;
  return <RecordRow tags={tags} subagent={subagent} text={<Linked text={e.text} persona={persona} who={who} />} count={count} picked={picked} onPress={onPress} ext={ext} />;
}

/** 吹き出し。押すと、話した側の人格のその記録の詳細を開く。開けなければ字だけ。 */
function TalkBubble({ e }: { e: Rec }) {
  const { who, onOpen, picked } = useHome();
  const t = openOf(e, who);
  return (
    <Bubble side={e.direction === "received" ? "received" : "sent"} place="timeline" pending={digestPending(e)} picked={isPicked(t, picked)} onPress={t ? () => onOpen(t.id, t.seq) : undefined}>
      <Digest e={e} who={who} />
    </Bubble>
  );
}

const MISS: Record<string, string> = { undelivered: "届かず", refused: "断られた" };

/** 送り先の行。「→ 🦊 den/サブ · 報告」。受けた記録は「→ 受けた人格」。名前を「…」で詰める（種類は詰めない）。 */
function ToLine({ e }: { e: Rec }) {
  const { who } = useHome();
  const received = e.direction === "received";
  const id = received ? e.persona : e.peer;
  const w = received ? who.ownerOf(e) : who.peerOf(e);
  const to = `${w.emoji} ${w.name}`;
  const act = actLabel(e.act) as string;
  const miss = MISS[e.status ?? ""];
  return (
    <>
      <span className={styles.tn} title={to}>
        <span className={styles.tar}>→ </span>
        <PersonaLink id={id} who={who} className={styles.tnx}>
          {to}
        </PersonaLink>
      </span>{" "}
      {act ? <span className={styles.tk}>{`· ${act}`}</span> : null}
      {miss ? <span className={`${styles.tk} ${styles.tmiss}`}>{` · ${miss}`}</span> : null}
    </>
  );
}

/** ぶら下げた返事を、話した人ごとの塊にする。メッセージは塊を始め（「返事」のバッジ）、記録は同じ人格の塊に続ける。 */
function threadBlocks(items: { kind: "msg" | "ev"; e: Rec }[], who: People) {
  const blocks: { persona: string | null; who: Who; act: string | null; entries: { kind: "msg" | "ev"; e: Rec }[] }[] = [];
  for (const x of items) {
    const w = x.kind === "msg" ? who.speakerOf(x.e) : who.ownerOf(x.e);
    const last = blocks[blocks.length - 1];
    if (x.kind === "ev" && last && last.persona === x.e.persona) {
      last.entries.push(x);
      continue;
    }
    const persona = x.kind === "msg" && x.e.direction === "received" ? x.e.peer ?? null : x.e.persona ?? null;
    blocks.push({ persona, who: w, act: x.kind === "msg" ? (actLabel(x.e.act) as string) || (actLabel("reply") as string) : null, entries: [x] });
  }
  return blocks;
}

/** 質問のカード。答えを待つ間は、その場で答え・取り下げられる。 */
export function Question({ q }: { q: FullQuestion }) {
  const { who, ask } = useHome();
  const p = who.byId(q.persona);
  const url = p && typeof p.session_url === "string" && /^https?:\/\//i.test(p.session_url) ? p.session_url : null;
  return (
    <QuestionCard
      q={{ ...q, state: q.state as QuestionCardData["state"], choices: q.choices ?? [], recommend: q.recommend ?? undefined, answer: q.answer ? { choice: q.answer.choice ?? undefined, text: q.answer.text ?? undefined } : undefined, reason: q.reason ?? undefined }}
      chatUrl={url}
      isDisabled={!!ask.busy || !ask.linked}
      isBusy={ask.busy === q.id}
      onAnswer={(n) => ask.answer(q, n)}
      onDismiss={() => ask.dismiss(q)}
      onChat={() => ask.chat(q)}
      onSignin={q.kind === "account" && typeof q.profile === "string" ? () => pushOpen(withSignin(location.pathname + location.search, q.profile!)) : undefined}
    />
  );
}

/** 並びの 1 項目。 */
function TimelineItem({ it, stamped }: { it: Item; stamped: boolean }): ReactNode {
  const { who } = useHome();
  switch (it.kind) {
    case "line":
      return (
        <li className={styles.line} data-kind="line">
          <span>{lineStamp(it.at, it.day)}</span>
        </li>
      );
    case "sep": {
      // 受けた側だけの talk の段は送り主、リポジトリと全体の記録の段は家のアイコン（名前はそのリポジトリのメインへのリンク）
      const w = it.from ? who.peerOf(it.from) : it.shared ? who.sharedWho(it.shared) : who.ownerOf({ seq: 0, at: 0, kind: "", persona: it.persona, persona_name: it.name ?? null });
      const id = it.from ? it.from.peer : it.shared ? w.main : it.persona;
      return (
        <li className={styles.sep} data-kind="sep">
          <PersonaLink id={id} who={who} className={styles.who}>
            <span className={styles.bem} aria-hidden="true">
              <Emoji w={w} />
            </span>
            <span className={styles.bname} title={w.name}>
              {w.name}
            </span>
          </PersonaLink>
          {stamped ? <span className={styles.btime}>{sepStamp(it.at)}</span> : null}
        </li>
      );
    }
    case "ev":
      return (
        <li data-kind="ev">
          <EventRow e={it.e} />
        </li>
      );
    case "q":
      return (
        <li data-kind="q">
          <Question q={it.q} />
        </li>
      );
    case "msg":
      return (
        <>
          <li data-kind="msg">
            <TalkBubble e={it.e} />
          </li>
          {it.to ? (
            <li className={styles.to} data-kind="to">
              <ToLine e={it.e} />
            </li>
          ) : null}
        </>
      );
    case "th":
      return (
        <li className={styles.th} data-kind="th">
          {threadBlocks(it.items, who).map((b, i) => (
            <div className={styles.rp} key={i}>
              <div className={styles.rw}>
                <PersonaLink id={b.persona} who={who} className={styles.rwho}>
                  <span className={styles.bem} aria-hidden="true">
                    <Emoji w={b.who} />
                  </span>
                  <span className={styles.rn} title={b.who.name}>
                    {b.who.name}
                  </span>
                </PersonaLink>
                {b.act ? <span className={styles.ra}>{b.act}</span> : null}
              </div>
              {b.entries.map((x) =>
                x.kind === "msg" ? (
                  <TalkBubble key={`m${x.e.seq}`} e={x.e} />
                ) : (
                  <div className={styles.tev} key={`e${x.e.seq}`}>
                    <EventRow e={x.e} />
                  </div>
                ),
              )}
            </div>
          ))}
        </li>
      );
  }
}

/**
 * タイムラインの並び。stamped は、人格の段の右端に時刻を出し、段の上に線を引く（通知の画面）。
 * flush は、列のカードの一番上に置くとき（ホームと通知の画面）に、最初の段の上の余白を外す。
 */
export function Timeline({ items, stamped = false, flush = false }: { items: Item[]; stamped?: boolean; flush?: boolean }) {
  return (
    <ol className={[styles.stream, stamped && styles.stamped, flush && styles.flush].filter(Boolean).join(" ")} data-testid="timeline">
      {items.map((it) => (
        <TimelineItem key={it.key} it={it} stamped={stamped} />
      ))}
    </ol>
  );
}
