// 押した記録の詳細。イシューのログ、担当の列、ホームのタイムラインと issue の列で共通の 1 つの部品。
// - 記録の行か吹き出しを押すと（RecordContext の open）、画面の右端に重ねて出す。見出しは左から ✕、人格の絵文字と名前、ピン。中身は Zoom.tsx。
// - ピンを押すと、列として中身の右に並べる。固定したかは保存し（prefs.ts の RECORD_PIN）、軸やリポジトリを替えても保つ。ピンを出すのは、レールと一覧を並べられる幅で 2 列からだけ。
//   固定しているときは、押した行の列が詳細の左に見える所まで横にスクロールする（ホームでは動かさない）。1 列では全面に出し、下のタブのバーを出さない。
// - 開いている記録はアドレスに載せる（address.ts の withRecord）。重ねて開いたときは履歴に積み、戻るで閉じる。開いたまま、ほかの記録を押したら詳細だけを替える（積まない）。
//   軸を替えても開いたままにし、ほかの表示かリポジトリに替えると閉じる（history.ts の keepRecord）。開いたまま移った後に閉じたら、積んだ分を戻り、移った表示は保つ（leaveRecord）。
//   詳細の中のリンク（番号など）で移ると、どの幅でも詳細を閉じ、戻ると詳細を開く前の表示に着く（history.ts の goFromRecord）。人格が一覧から外れたら閉じる。
// - 閉じたとき、詳細の中にフォーカスがあれば、押した行へ戻す。Esc で閉じる。
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { type Place, type RecordAt, recordOf, withRecord } from "./address.ts";
import type { PersonaList } from "./den.ts";
import { leaveRecord, pushRecord, stackRecord, swapRecord, useEntry } from "./history.ts";
import { people } from "./home-model.ts";
import { inField, isComposing } from "./keys.ts";
import { CloseIcon, PinIcon } from "./icons.tsx";
import type { Layout } from "./layout.ts";
import { RECORD_PIN, usePref } from "./prefs.ts";
import { Zoom } from "./Zoom.tsx";
import styles from "./Record.module.css";

/** 記録の詳細の開け閉め。at は開いている記録（なければ null）、open は人格 id の記録 seq の詳細を開く、close は閉じる。 */
export type RecordCtl = { at: RecordAt | null; open: (id: string, seq: number) => void; close: () => void };
export const RecordContext = createContext<RecordCtl>({ at: null, open: () => {}, close: () => {} });
/** 記録の詳細の開け閉め（App が渡したもの）。 */
export const useRecord = (): RecordCtl => useContext(RecordContext);

/** 詳細の置き方。over は右端に重ねる、pin は列として右に並べる、full は全面。 */
export type RecordShape = "over" | "pin" | "full";

/**
 * 詳細の開け閉めと置き方。place は今の表示、list は人格の一覧（届くまでは、開いた記録の人格を確かめない）、layout は幅の形。
 * shape は開いていなければ null。
 */
export function useRecordState(place: Place, list: PersonaList | undefined, layout: Layout) {
  const entry = useEntry();
  const [pin, setPin] = usePref(RECORD_PIN);
  const at0 = useMemo(() => {
    const u = new URL(entry.href, location.origin);
    return recordOf(u.pathname, u.search, place);
  }, [entry.href, place]);
  // 一覧にいない人格の記録は開かない（一覧が届いてから確かめる）
  const gone = !!at0 && !!list && !list.personas.some((p) => p.id === at0.id);
  const at = gone ? null : at0;
  const canPin = layout.cols > 1 && layout.dockable;
  const pinned = pin && canPin;
  const shape: RecordShape | null = !at ? null : layout.cols === 1 ? "full" : pinned ? "pin" : "over";
  // 押した要素。閉じたときにフォーカスを戻す
  const pressed = useRef<Element | null>(null);
  const here = () => location.pathname + location.search;

  const open = useCallback(
    (id: string, seq: number) => {
      pressed.current = document.activeElement;
      const href = withRecord(here(), { id, seq });
      const now = recordOf(location.pathname, location.search, place);
      if (href === here()) return;
      // 重ねて開いたときだけ積む（固定した詳細と、開いたまま替えたときは置き換える）
      if (!now && !pinned) pushRecord(href);
      else swapRecord(href);
    },
    [place, pinned],
  );
  const close = useCallback(() => {
    const back = document.getElementById("record")?.contains(document.activeElement) ? pressed.current : null;
    leaveRecord(withRecord(here(), null));
    if (back instanceof HTMLElement && back.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, []);

  // 人格が一覧から外れたら、アドレスからも外す。開いて積んだ項目にいれば、積んだ分を戻る（次の戻るが何もしないように見えない）
  useEffect(() => {
    if (gone) leaveRecord(withRecord(here(), null));
  }, [gone]);
  // 開いたら、1 列では詳細にフォーカスを移す
  const key = at ? `${at.id}:${at.seq}` : null;
  useEffect(() => {
    if (key && shape === "full") document.getElementById("record")?.focus({ preventScroll: true });
  }, [key, shape]);
  // 固定しているとき、押した行の列が詳細の左に見える所まで横にスクロールする（ホームでは列を動かさない）
  const home = place.view === "home";
  useEffect(() => {
    if (!key || shape !== "pin" || home) return;
    const f = requestAnimationFrame(() => document.querySelector("#view [data-picked]")?.closest("section")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    return () => cancelAnimationFrame(f);
  }, [key, shape, home]);
  // 積まずに固定して開いた詳細を、幅を狭めて重ねるか全面に出したら、積んだ形にする（戻るで詳細を閉じる）
  // 設定の画面を開いている間は詳細を出さないので積まない（設定の画面の項目を置き換えない）。前の形は覚えたままにし、閉じたら積む
  const settings = !!entry.settings;
  const was = useRef(shape);
  useEffect(() => {
    if (settings) return;
    const before = was.current;
    was.current = shape;
    if (before !== "pin" || !shape || shape === "pin" || entry.record) return;
    stackRecord(here(), withRecord(here(), null));
  }, [shape, entry.record, settings]);
  // Esc で閉じる（メニューを開いていれば、メニューが先に受けて閉じる）。重ねて出している一覧（ドロワー。並べている一覧は除く）があれば、一覧を先に閉じる（Shell.tsx）。
  // 受けたら preventDefault して、ほかの受け口に 2 つ目を閉じさせない。日本語の変換を Esc で取り消すとき（isComposing）と、入力欄（質問のカードの欄など）の中では何もしない。
  // 設定の画面を開いている間は詳細を出していないので、受けない
  useEffect(() => {
    if (!at || settings) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isComposing(e) || inField(e.target)) return;
      if (document.querySelector("#drawer[data-open]")) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [at, close, settings]);

  const ctl: RecordCtl = useMemo(() => ({ at, open, close }), [at, open, close]);
  return { ctl, shape, canPin, pinned, setPin, home };
}

export type RecordPaneProps = {
  ctl: RecordCtl;
  shape: RecordShape | null;
  canPin: boolean;
  pinned: boolean;
  setPin: (pin: boolean) => void;
  /** ホームの画面か。 */
  home: boolean;
  list: PersonaList | undefined;
};

/** 詳細。開いていなければ出さない。 */
export function RecordPane({ ctl, shape, canPin, pinned, setPin, home, list }: RecordPaneProps): ReactNode {
  const personas = list?.personas;
  const who = useMemo(() => people(personas ?? []), [personas]);
  const at = ctl.at;
  if (!at || !shape) return null;
  const w = who.who(at.id);
  // 人格の一覧が届くまでは、人格の id を出す（見出しを空にしない）
  const name = w ? `${w.emoji} ${w.name}` : at.id;
  return (
    <aside className={styles.record} data-shape={shape} id="record" tabIndex={-1} aria-label="記録の詳細" data-testid="record">
      <div className={styles.head}>
        <button type="button" className={styles.icon} id="recordClose" aria-label="閉じる" title="閉じる" onClick={ctl.close}>
          <CloseIcon />
        </button>
        <h2 className={styles.name} title={name}>
          {name}
        </h2>
        {canPin ? (
          <button type="button" className={styles.icon} id="recordPin" aria-pressed={pinned} aria-label="固定する" title={pinned ? "固定を外す" : "固定する"} onClick={() => setPin(!pinned)}>
            <PinIcon />
          </button>
        ) : null}
      </div>
      {/* 記録を替えたら作り直す（前の記録の読みと印を持ち越さない） */}
      <Zoom key={`${at.id}:${at.seq}`} of={at.id} center={at.seq} who={who} home={home} />
    </aside>
  );
}
