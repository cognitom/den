// コンソールのアイコン（SVG）。大きさは置く所の CSS が決め、色は字の色（currentColor）で描く。
// 記録の行頭に並べるタグのアイコン（TagIcons）と、サブエージェントの印（SubagentMark）、オールグリーンの印（AllGreenMark）もここに置く。
import type { ReactNode } from "react";
import styles from "./icons.module.css";

type SvgProps = { children: ReactNode; box?: number; width?: string; icon?: string };

/** 線のアイコン。既定は 16px の枠で太さ 1.6。 */
const Line = ({ children, box = 16, width = "1.6", icon }: SvgProps) => (
  <svg viewBox={`0 0 ${box} ${box}`} fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-icon={icon}>
    {children}
  </svg>
);
/** 24px の枠の線のアイコン。 */
const Line24 = ({ children, width = "2" }: { children: ReactNode; width?: string }) => (
  <Line box={24} width={width}>
    {children}
  </Line>
);
/** 塗りのアイコン。 */
const Solid = ({ children, icon }: { children: ReactNode; icon?: string }) => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" data-icon={icon}>
    {children}
  </svg>
);

/* ---------- 外枠と画面のバー ---------- */

/** 「☰」。 */
export const ListIcon = () => (
  <Line box={20} width="1.8">
    <path d="M3 5h14M3 10h14M3 15h14" />
  </Line>
);
/** ログ（イシューのログの列の見出し）。 */
export const RadarIcon = () => (
  <Line24 width="2.2">
    <path d="M21 12a9 9 0 1 1-9-9" />
    <path d="M16.5 12a4.5 4.5 0 1 1-4.5-4.5" />
    <path d="M12 12l6.6-6.6" />
  </Line24>
);
export const HomeIcon = () => (
  <Line>
    <path d="M2.5 7.5L8 3l5.5 4.5" />
    <path d="M4 6.5V13h8V6.5" />
  </Line>
);
/** 鐘。「通知」と、連絡のカードの見出し。 */
export const BellIcon = () => (
  <Line>
    <path d="M4 11.5V7.25a4 4 0 0 1 8 0v4.25" />
    <path d="M2.75 11.5h10.5" />
    <path d="M6.75 13.75h2.5" />
  </Line>
);
/** 扉に入る矢印。アカウントの通知のカードの見出しと、「サインイン」の画面。 */
export const SigninIcon = () => (
  <Line>
    <path d="M9.5 2.75h2.75a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H9.5" />
    <path d="M2.75 8h7" />
    <path d="M7 5.25L9.75 8 7 10.75" />
  </Line>
);
export const FolderIcon = () => (
  <Line>
    <path d="M1.75 4a1 1 0 0 1 1-1h3.5l1.5 1.75h5.5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />
  </Line>
);
/** 開いた issue。 */
export const IssueIcon = () => (
  <Line>
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="1" fill="currentColor" />
  </Line>
);
/** 完了で閉じた issue（丸囲みのチェック）。 */
export const IssueDoneIcon = () => (
  <Line icon="issue-done">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M5.6 8.2l1.6 1.6 3.2-3.4" />
  </Line>
);
/** 見送りで閉じた issue（丸に斜線）。 */
export const IssueSkipIcon = () => (
  <Line icon="issue-skip">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M4.1 11.9l7.8-7.8" />
  </Line>
);
/** 人 2 人（担当）。 */
export const MembersIcon = () => (
  <Line>
    <circle cx="6" cy="5" r="2.5" />
    <path d="M1.5 13.25v-1a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v1" />
    <path d="M10.5 2.65a2.5 2.5 0 0 1 0 4.7" />
    <path d="M12.25 9.4a3 3 0 0 1 2.25 2.85v1" />
  </Line>
);
/** 人 1 人（設定のメニューの「アカウント」）。 */
export const PersonIcon = () => (
  <Line>
    <circle cx="8" cy="5" r="2.75" />
    <path d="M3 13.75v-.75a3.5 3.5 0 0 1 3.5-3.5h3a3.5 3.5 0 0 1 3.5 3.5v.75" />
  </Line>
);
/** 書類（レポート）。 */
export const DocIcon = () => (
  <Line>
    <path d="M9.5 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V5z" />
    <path d="M9.5 1.75V5h3.25" />
    <path d="M5.75 8.25h4.5M5.75 11h4.5" />
  </Line>
);
/** 浮き輪（サポート）。20px で描いて、線の太さがレールのほかのアイコンと同じ 2px になる。 */
export const BuoyIcon = () => (
  <Line24 width="2.4">
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="3.8" />
    <path d="M5.6 5.6l3.7 3.7M14.7 9.3l3.7-3.7M14.7 14.7l3.7 3.7M9.3 14.7l-3.7 3.7" />
  </Line24>
);
/** サポートの紹介のダイアログの、頼めることの行頭のアイコン（太さ 1.5）。設定のバックアップは SyncIcon（ほかと同じ太さ 1.5）。 */
export const SupportCanIcon = ({ kind }: { kind: "clock" | "import" | "folder" | "sync" | "filter" }) =>
  kind === "sync" ? (
    <SyncIcon width="1.5" />
  ) : (
    <Line width="1.5">
      {kind === "clock" ? (
        <>
          <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z" />
          <path d="M8 5v3.2l2 1.3" />
        </>
      ) : kind === "import" ? (
        <>
          <path d="M8 2v8M5 7l3 3 3-3" />
          <path d="M3 12.5h10" />
        </>
      ) : kind === "folder" ? (
        <>
          <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
          <path d="M8 7.5v3.5M6.25 9.25h3.5" />
        </>
      ) : (
        <path d="M2.5 3h11L9.5 8v4.5l-3 1.5V8z" />
      )}
    </Line>
  );
/** 歯の付いた歯車（設定）。 */
export const GearIcon = () => (
  <Line24>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </Line24>
);
/** 画びょう（列として固定する）。固定している間は CSS で塗る。 */
export const PinIcon = () => (
  <Line24>
    <path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.7l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </Line24>
);
export const CloudIcon = () => (
  <Line>
    <path d="M4.5 12.5h7.2a2.8 2.8 0 0 0 .4-5.6A4 4 0 0 0 4.4 6.3 3.1 3.1 0 0 0 4.5 12.5z" />
  </Line>
);
export const PcIcon = () => (
  <Line>
    <rect x="2" y="3" width="12" height="8" rx="1.2" />
    <path d="M6 13.5h4" />
    <path d="M8 11v2.5" />
  </Line>
);
export const ReloadIcon = () => (
  <Line>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 2.5V5h-2.5" />
  </Line>
);
/** 扉（おいとま・ログアウト）。 */
export const DoorIcon = () => (
  <Line>
    <path d="M9.5 2.5h-5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h5" />
    <path d="M7 8h7" />
    <path d="M11.5 5.5L14 8l-2.5 2.5" />
  </Line>
);
/** 回る 2 本の矢（保存とバックアップ）。 */
export const SyncIcon = ({ width }: { width?: string } = {}) => (
  <Line width={width}>
    <path d="M13 6.5A5 5 0 0 0 3.6 5" />
    <path d="M3.5 2.5V5H6" />
    <path d="M3 9.5A5 5 0 0 0 12.4 11" />
    <path d="M12.5 13.5V11H10" />
  </Line>
);
export const FunnelIcon = () => (
  <Line>
    <path d="M2.5 3.5h11l-4.3 5v4.2l-2.4 1.2V8.5z" />
  </Line>
);
/** プロンプト（>_。コマンドフィルター）。 */
export const PromptIcon = () => (
  <Line>
    <path d="M2.5 4.5L6 8l-3.5 3.5" />
    <path d="M8 12h5.5" />
  </Line>
);
/** チェック（メニューの選んだ項目、質問の答え）。 */
export const CheckIcon = () => (
  <Line>
    <path d="M3.5 8.5l3 3 6-7" />
  </Line>
);
/** 太いチェック。9px でも細く見えないよう線を 2 にする（1 列のホームの下のタブの、オールグリーンの丸）。 */
export const BoldCheckIcon = () => (
  <Line width="2">
    <path d="M3.5 8.5l3 3 6-7" />
  </Line>
);
/** 吹き出し（会話のタグ talk と同じ形）。 */
export const TalkIcon = () => (
  <Line icon="talk">
    <path d="M2.5 4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1z" />
  </Line>
);
export const SearchIcon = () => (
  <Line box={20} width="1.8">
    <circle cx="9" cy="9" r="5.5" />
    <path d="M13.2 13.2L17 17" />
  </Line>
);

/* ---------- 向きと操作 ---------- */

/** 「⌄」。 */
export const ChevronIcon = () => (
  <Line width="1.8">
    <path d="M4 6l4 4 4-4" />
  </Line>
);
/** 「‹」。 */
export const LeftIcon = () => (
  <Line width="1.8">
    <path d="M10 4L6 8l4 4" />
  </Line>
);
/** 「›」（右にサブメニューを出す）。 */
export const RightIcon = () => (
  <Line width="1.8">
    <path d="M6 4l4 4-4 4" />
  </Line>
);
/** 上向きの矢印（新しい記録）。 */
export const UpIcon = () => (
  <Line>
    <path d="M8 13V3.5" />
    <path d="M3.5 8L8 3.5 12.5 8" />
  </Line>
);
/** 外へのリンク（↗）。 */
export const ExtIcon = () => (
  <Line>
    <path d="M6.5 3.5H3.5v9h9v-3" />
    <path d="M9 2.5h4.5V7" />
    <path d="M13.5 2.5L7.5 8.5" />
  </Line>
);
/** コピー（重ねた 2 枚の紙）。 */
export const CopyIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="5" y="5" width="8" height="9" rx="1.5" />
    <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H10" />
  </svg>
);
/** 「✕」。 */
export const CloseIcon = () => (
  <Line>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Line>
);
/** 「＋」。 */
export const PlusIcon = () => (
  <Line>
    <path d="M8 3v10M3 8h10" />
  </Line>
);
/** 「−」。 */
export const MinusIcon = () => (
  <Line>
    <path d="M3 8h10" />
  </Line>
);
/** 「⋯」（そのほかの操作のメニュー）。 */
export const MoreIcon = () => (
  <Solid>
    <circle cx="3.5" cy="8" r="1.3" />
    <circle cx="8" cy="8" r="1.3" />
    <circle cx="12.5" cy="8" r="1.3" />
  </Solid>
);
/** 箇条書き（メモリの容量）。 */
export const BulletsIcon = () => (
  <Line>
    <path d="M6 4h8M6 8h8M6 12h8" />
    <path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01" />
  </Line>
);
export const ReplyIcon = () => (
  <Line>
    <path d="M6.5 4L3 7.5 6.5 11" />
    <path d="M3 7.5h6a4 4 0 0 1 4 4v1" />
  </Line>
);
/** 右向きの三角（キュー、今すぐ開く）。 */
export const PlayIcon = () => (
  <Solid icon="play">
    <path d="M4.5 2.8a.8.8 0 0 1 1.2-.7l7.6 5.2a.8.8 0 0 1 0 1.4l-7.6 5.2a.8.8 0 0 1-1.2-.7z" />
  </Solid>
);
/** 四角（停止）。 */
export const StopIcon = () => (
  <Solid icon="stop">
    <rect x="3" y="3" width="10" height="10" rx="1.6" />
  </Solid>
);
/** 戻す向きの矢印（要検討）。 */
export const UndoIcon = () => (
  <Line icon="undo">
    <path d="M5.5 3.5L2.5 6.5l3 3" />
    <path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7" />
  </Line>
);
/** 盾にチェック（受け入れる）。 */
export const ShieldIcon = () => (
  <Line icon="shield">
    <path d="M8 1.8l5 1.9v4c0 3.2-2.2 5.4-5 6.5-2.8-1.1-5-3.3-5-6.5v-4z" />
    <path d="M5.6 8l1.7 1.7 3.2-3.4" />
  </Line>
);

/* ---------- 状態と印 ---------- */

/** 星の形（「重要」の印と、共有のメモリのコアルール）。 */
const STAR_D = "M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z";
/** 星。filled なら塗り（★）、でなければ線（☆）。 */
export const StarIcon = ({ filled = false }: { filled?: boolean }) => (
  <Line icon={filled ? "star-filled" : "star"}>
    <path fill={filled ? "currentColor" : "none"} d={STAR_D} />
  </Line>
);
/** 丸の中に「?」（質問のカードの見出し）。 */
export const QuestionIcon = () => (
  <Line>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.3 6.3a1.8 1.8 0 1 1 2.5 1.6c-.5.3-.8.6-.8 1.2" />
    <circle cx="8" cy="11.3" r=".4" fill="currentColor" />
  </Line>
);
/** 丸の中にチェック（承認のカードの見出し）。 */
export const ApproveIcon = () => (
  <Line>
    <circle cx="8" cy="8" r="6" />
    <path d="M5.4 8.2l1.8 1.8 3.4-3.6" />
  </Line>
);
/**
 * 要約のフラグ（しかめ面）。メニューでは線で描き、吹き出しの横の印（filled）では丸を塗って、目と口を容れ物の地（--match-enclosing-surface）で抜く。
 */
export const FlagIcon = ({ filled = false }: { filled?: boolean }) => {
  const k = filled ? { stroke: "var(--match-enclosing-surface)" } : undefined;
  return (
    <svg data-icon="frown" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill={filled ? "currentColor" : "none"} />
      <path style={k} d="M5.4 11.2c1.5-1.3 3.7-1.3 5.2 0" />
      <circle style={k} cx="5.9" cy="6.4" r=".4" />
      <circle style={k} cx="10.1" cy="6.4" r=".4" />
    </svg>
  );
};
/** 日記（引き継ぎ元）。角を折った紙と 2 本の行。 */
export const DiaryIcon = () => (
  <Line>
    <path d="M4 2.5h5.5L12 5v8.5H4z" />
    <path d="M9.5 2.5V5H12" />
    <path d="M6 8h4M6 10.5h4" />
  </Line>
);
/** 対応中の旗（旗を塗ったもの）。 */
export const WorkingIcon = () => (
  <Line icon="flag">
    <path d="M3.5 14.5v-12" />
    <path fill="currentColor" d="M3.5 2.5h8l-2 3 2 3h-8" />
  </Line>
);
/** 待ち（止めている issue が閉じるのを待つ issue）。通行止めの柵。 */
export const BlockedIcon = () => (
  <Line>
    <rect x="1.75" y="3.75" width="12.5" height="5" rx="1" />
    <path d="M4.25 8.75v4M11.75 8.75v4M2.75 12.75h3M10.25 12.75h3" />
  </Line>
);
/** 鍵（マージ権）。 */
export const KeyIcon = () => (
  <Line icon="key">
    <circle cx="5.5" cy="10.5" r="3" />
    <path d="M7.7 8.3L13.5 2.5" />
    <path d="M11 5l1.5 1.5" />
  </Line>
);
export const LockIcon = () => (
  <Line>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </Line>
);
export const GlobeIcon = () => (
  <Line>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.25 8h11.5" />
    <path d="M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z" />
  </Line>
);
export const ClockIcon = () => (
  <Line>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 4.75V8l2.25 1.5" />
  </Line>
);
export const CalendarIcon = () => (
  <Line>
    <rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.2" />
    <path d="M2.25 6.5h11.5M5.25 1.75v3M10.75 1.75v3" />
  </Line>
);
/** 塗った警告の三角（気にすべき点の数）。「!」は容れ物の地で抜く。 */
export const WarnIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path fill="currentColor" d="M7.13 1.95a1 1 0 0 1 1.74 0l6.2 11.05a1 1 0 0 1-.87 1.5H1.8a1 1 0 0 1-.87-1.5z" />
    <path d="M8 5.75v3.5" stroke="var(--match-enclosing-surface)" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="8" cy="11.6" r=".95" fill="var(--match-enclosing-surface)" />
  </svg>
);

/* ---------- PR ---------- */

export const PrIcon = () => (
  <Line>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6" />
    <path d="M11.5 11V6.5a2 2 0 0 0-2-2H7" />
    <path d="M8.5 3L7 4.5 8.5 6" />
  </Line>
);
/** マージ済みの PR。PrIcon と同じ線で、下の 2 つの点を 1 本の枝にまとめる。 */
export const MergedIcon = () => (
  <Line>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="8.5" r="1.5" />
    <path d="M4.5 5v6" />
    <path d="M4.5 5c0 2.2 1.8 3.5 4 3.5H10" />
  </Line>
);
/** マージせずに閉じた PR。PrIcon の右の枝を × にする。 */
export const PrClosedIcon = () => (
  <Line>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6" />
    <path d="M11.5 11V8" />
    <path d="M9.8 2.3l3.4 3.4M13.2 2.3L9.8 5.7" />
  </Line>
);
/** オールグリーンの PR の印。緑（--ok）の丸に白いチェック。ダークでも白。 */
export const AllGreenIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="7.5" fill="var(--ok)" />
    <path d="M4.7 8.3l2.2 2.2 4.4-4.8" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
/** PR の番号の後ろに置く、オールグリーンの印（15px）。 */
export const AllGreenMark = () => (
  <span className={styles.agreen} role="img" aria-label="オールグリーン" title="オールグリーン">
    <AllGreenIcon />
  </span>
);

/* ---------- 記録のタグ ---------- */

/** 記録のタグ。並べる順は記録が持つ順。 */
export type Tag = "den" | "github" | "talk" | "claude" | "docker" | "shell" | "web" | "tool" | "important" | "alert" | "danger";
/** タグの決まった順。絞り込みのメニューはこの順に並べる。 */
export const TAGS: Tag[] = ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"];
// 重さの段（important・alert・danger）は塗りつぶし。alert と danger の「!」は容れ物の地（--match-enclosing-surface）で抜き、選んだ行の地にも合わせる
const knock = { stroke: "var(--match-enclosing-surface)" };
const TAG_PATHS: Record<Tag, ReactNode> = {
  den: (
    <>
      <path d="M2.5 7.5L8 3l5.5 4.5" />
      <path d="M4 6.5V13h8V6.5" />
    </>
  ),
  github: (
    <>
      <circle cx="5" cy="3.5" r="1.5" />
      <circle cx="5" cy="12.5" r="1.5" />
      <circle cx="11" cy="6" r="1.5" />
      <path d="M5 5v6" />
      <path d="M11 7.5c0 2-2 2.5-6 3.5" />
    </>
  ),
  talk: <path d="M2.5 4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1z" />,
  claude: <path d="M8 2v12M2.8 5l10.4 6M2.8 11l10.4-6" />,
  docker: (
    <>
      <path d="M2.5 5L8 2.5 13.5 5v6L8 13.5 2.5 11z" />
      <path d="M2.5 5L8 7.5 13.5 5M8 7.5v6" />
    </>
  ),
  shell: (
    <>
      <path d="M3 5l3 3-3 3" />
      <path d="M8 11.5h5" />
    </>
  ),
  web: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11" />
      <path d="M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5C6.3 11.9 5.5 10.1 5.5 8S6.3 4.1 8 2.5z" />
    </>
  ),
  // ツールボックス（取っ手の付いた箱）
  tool: (
    <>
      <rect x="2" y="5.5" width="12" height="8" rx="1.2" />
      <path d="M5.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5" />
      <path d="M2 9.25h12" />
    </>
  ),
  important: <path fill="currentColor" d={STAR_D} />,
  alert: (
    <>
      <path fill="currentColor" d="M8 2.5l6 10.5H2z" />
      <path style={knock} d="M8 6.5v3" />
      <path style={knock} d="M8 11.3v.2" />
    </>
  ),
  danger: (
    <>
      <path fill="currentColor" d="M5.5 2h5L14 5.5v5L10.5 14h-5L2 10.5v-5z" />
      <path style={knock} d="M8 5v3.5" />
      <path style={knock} d="M8 10.8v.2" />
    </>
  ),
};
/** タグのアイコン。 */
export const TagIcon = ({ tag }: { tag: Tag }) => <Line>{TAG_PATHS[tag]}</Line>;

/** 文の頭に並べるタグのアイコン（13px。間 3px、--muted。重要は --mark、警告と危険は --crit）。並び全体にタグ名を読み上げとツールチップで付ける。タグがなければ何も出さない。 */
export function TagIcons({ tags }: { tags: Tag[] }) {
  if (!tags.length) return null;
  const said = tags.join(" ");
  return (
    <span className={styles.ics} role="img" aria-label={said} title={said}>
      {tags.map((t, i) => (
        <span key={`${t}-${i}`} className={styles.ic} data-tag={t} title={t}>
          <TagIcon tag={t} />
        </span>
      ))}
    </span>
  );
}

/** サブエージェントのマーク（└ の先に黒丸）。 */
export const SubagentIcon = () => (
  <Line>
    <path d="M8 1v4.5A2.5 2.5 0 0 0 10.5 8H12" />
    <circle cx="14" cy="8" r="1.5" fill="currentColor" stroke="none" />
  </Line>
);
/** 記録の行頭（タグのアイコンの前）に置く、サブエージェントの印（15px、--muted を 75%）。 */
export const SubagentMark = () => (
  <span className={styles.submark} role="img" aria-label="サブエージェント" title="サブエージェント">
    <SubagentIcon />
  </span>
);
