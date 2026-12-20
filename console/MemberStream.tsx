// 担当の列の流れ。会話の相手の段、吹き出し、記録の行、質問のカード、時間が空いた所の点線を、新しいものを下に並べる。
// 並びは members-model.ts の streamItems（apply.js の buildStream）が決める。記録の行・質問のカードはホームと同じ部品（Timeline.tsx の EventRow・Question）、吹き出しは Bubble。
// 吹き出しを長押しすると、要約のフラグのメニュー（「要約がおかしい」「フラグを外す」）を開く。同じメッセージが送り主と宛先の両方の列に出るので、メニューは長押しした列にだけ出る。
import { flaggedOf, canFlagMenu, peerLabel } from "./apply.js";
import { cssZoom } from "./align.ts";
import { Bubble } from "./Bubble.tsx";
import { FlagIcon } from "./icons.tsx";
import { Linked, PersonaLink } from "./Linked.tsx";
import { MenuItem } from "./Menu.tsx";
import type { FlagOver } from "./members-data.ts";
import { type Message, type StreamItem } from "./members-model.ts";
import { lineStamp } from "./home-model.ts";
import { EventRow, Question, isPicked, useHome } from "./Timeline.tsx";
import styles from "./MemberStream.module.css";

const MISS: Record<string, string> = { undelivered: "届かず", refused: "断られた" };

/** フラグのメニューの高さ（項目 44・内側 4 の上下・枠 1 の上下）と、吹き出しからの間（Menu.tsx の surface の flag）。CSS の px。 */
const FLAG_MENU_H = 54;
const FLAG_GAP = 6;
/** メニューの下にあける間。1 列では下のタブのバーの上まで（84px + 12px）。 */
const FLAG_MARGIN = 16;
const FLAG_MARGIN_ONE = 84 + 12;

/**
 * フラグのメニューを開く直前に、メニューが見えるまで流れをスクロールする。
 * 流れの終わりの近くでスクロールできる所がなければ、はみ出す分だけ流れの下をあける（閉じたら戻す）。
 */
function revealFlag(target: HTMLElement): () => void {
  const flow = target.closest<HTMLElement>("[data-flow]");
  const list = target.closest<HTMLElement>("[data-rows]");
  if (!flow || !list) return () => {};
  const z = cssZoom();
  // 下のタブは 1 列のときだけある
  const one = !!document.getElementById("memberTabs");
  const margin = (one ? FLAG_MARGIN_ONE : FLAG_MARGIN) * z;
  const bottom = target.getBoundingClientRect().bottom + (FLAG_GAP + FLAG_MENU_H) * z;
  // 流れの終わりより下にはみ出す分
  const room = Math.max(0, Math.ceil((bottom - (list.lastElementChild ?? list).getBoundingClientRect().bottom) / z));
  const was = list.style.paddingBottom;
  if (room) list.style.paddingBottom = `${8 + room}px`;
  const over = bottom - (flow.getBoundingClientRect().bottom - margin);
  if (over > 0) flow.scrollTop += over;
  return () => {
    list.style.paddingBottom = was;
  };
}

export type StreamProps = {
  /** 流れの人格の id（吹き出しの詳細を開く人格）。 */
  id: string;
  items: StreamItem[];
  /** 押した要約のフラグ（members-data.ts の useFlags）。 */
  over: FlagOver;
  /** 要約のフラグを付け外しする。seq はメッセージ、flagged は付けるか、was は今の値。 */
  onFlag: (seq: number, flagged: boolean, was: boolean) => void;
};

/** 吹き出し。押すと流れの人格のその記録の詳細を開く。作り直せる要約かフラグの付いた吹き出しは、長押しでフラグのメニューを開く。 */
function MessageItem({ id, m, over, onFlag }: { id: string; m: Message; over: FlagOver; onFlag: StreamProps["onFlag"] }) {
  const { who, onOpen, picked } = useHome();
  const side = m.direction === "sent" ? "sent" : "received";
  const flagged = flaggedOf({ flagOver: over }, m) as boolean;
  const menu = canFlagMenu({ flagOver: over }, m) as boolean;
  return (
    <Bubble
      side={side}
      place="stream"
      pending={typeof m.digest !== "string"}
      flagged={flagged}
      miss={MISS[m.status ?? ""]}
      picked={isPicked({ id, seq: m.seq }, picked)}
      onPress={() => onOpen(id, m.seq)}
      menu={
        menu ? (
          <MenuItem id={flagged ? "off" : "on"} textValue={flagged ? "フラグを外す" : "要約がおかしい"}>
            <span className={styles.flagic} aria-hidden="true">
              <FlagIcon />
            </span>
            {flagged ? "フラグを外す" : "要約がおかしい"}
          </MenuItem>
        ) : undefined
      }
      onMenuAction={(key) => onFlag(m.seq, key === "on", flagged)}
      menuSurface="flag"
      // 送った吹き出しのメニューは、右下にそろえる
      menuPlacement={side === "sent" ? "bottom end" : "bottom start"}
      onMenuOpening={revealFlag}
    >
      <Linked text={m.digest ?? ""} persona={id} who={who} />
    </Bubble>
  );
}

/** 会話の相手の段。絵文字と名前。den の中の相手の名前は、その人格の列へのリンク。 */
function SepItem({ m }: { m: Message }) {
  const { who } = useHome();
  const p = m.peer ? who.byId(m.peer) ?? null : null;
  const { emoji, name } = peerLabel(m, p) as { emoji: string; name: string };
  return (
    <PersonaLink id={m.peer} who={who} className={styles.who}>
      <span className={styles.bem} aria-hidden="true">
        {emoji}
      </span>
      <span className={styles.bname}>{name}</span>
    </PersonaLink>
  );
}

/** 列の流れ。項目は data-k に key を持つ（縦の位置合わせが同じ項目を探す。align.ts）。 */
export function MemberStream({ id, items, over, onFlag }: StreamProps) {
  return (
    <ol className={styles.stream} data-rows="" data-testid="member-stream">
      {items.map((it) => {
        switch (it.kind) {
          case "line":
            return (
              <li key={it.key} className={styles.line} data-k={it.key} data-kind="line" data-line="">
                <span>{lineStamp(it.at, it.day)}</span>
              </li>
            );
          case "sep":
            return (
              <li key={it.key} className={styles.sep} data-k={it.key} data-kind="sep">
                <SepItem m={it.m} />
              </li>
            );
          case "msg":
            return (
              <li key={it.key} data-k={it.key} data-kind="msg">
                <MessageItem id={id} m={it.m} over={over} onFlag={onFlag} />
              </li>
            );
          case "q":
            return (
              <li key={it.key} data-k={it.key} data-kind="q">
                <Question q={it.q} />
              </li>
            );
          default:
            return (
              <li key={it.key} data-k={it.key} data-kind="ev" data-shared={it.shared || undefined} data-seqs={it.n && it.n > 1 ? it.seqs.join(" ") : undefined}>
                <EventRow e={it.e} count={it.n && it.n > 1 ? it.n : undefined} />
              </li>
            );
        }
      })}
    </ol>
  );
}
