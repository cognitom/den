// どの画面にも共通の外枠。左のドロワー（Rail.tsx）、本文、下のタブのバー、つながらないときの帯。画面は Head・Pane・TabBar を使って中身を置く。
// 列の数とドロワーの置き方は幅で決め（layout.ts）、html の印（den-dock・den-thin・den-slim・den-one）で CSS に伝える。
// - 一覧をレールの右に並べるのは、並べられる幅（dockable）でピンで固定している間（beside）。ほかは ☰ で本文の上に重ねて出す（重ねたドロワーは履歴の層。history.ts）。
// - レールを並べる幅（docked）で一覧を並べていなければ、レールだけを並べる（den-thin）。一覧を並べられない幅では、レールを --rail-slim-w にする（den-slim）。
import { type MouseEvent, type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Place, type View, urlOf } from "./address.ts";
import { closeLayer, closeSettings, go, openLayer, useEntry } from "./history.ts";
import { isComposing } from "./keys.ts";
import type { Build, Persona } from "./den.ts";
import type { RepoRow } from "./data.ts";
import { ListIcon } from "./icons.tsx";
import type { Layout } from "./layout.ts";
import { useLayout } from "./screen.ts";
import { Drawer } from "./Rail.tsx";
import styles from "./Shell.module.css";

/** 画面の部品（Head）が外枠から読むもの。 */
type ShellState = { layout: Layout; docked: boolean; drawerOpen: boolean; inbox: number; toggleList: () => void };
const ShellContext = createContext<ShellState | null>(null);

/** 外枠の様子（幅の形、ドロワー、通知の数）。Shell の中で使う。 */
export function useShell(): ShellState {
  const s = useContext(ShellContext);
  if (!s) throw new Error("Shell の外です");
  return s;
}

export type ShellProps = {
  place: Place;
  /** 最後に見た軸。 */
  axis: View;
  /** 軸で出すリポジトリ（レールの軸の項目の行き先）。 */
  axisRepo: string | null;
  repos: RepoRow[] | null;
  support: Persona | null;
  inbox: number;
  server: Build | null;
  client: Build | null;
  /** リポジトリの一覧をピンで固定しているか（保存する好み）と、その書き方。 */
  pin: boolean;
  setPin: (pin: boolean) => void;
  /** den から応答がない（続けてつなげない）か、表示がいつの状態か（ms。まだ何も届いていなければ null）、つなぎ直す。 */
  down: boolean;
  updatedAt: number | null;
  retry: () => void;
  onReload: () => void;
  onLogout: () => Promise<void>;
  /** 下のタブのバーの中身（TabBar）。なければバーを出さない。 */
  tabs?: ReactNode;
  children: ReactNode;
};

/** html の印を付け外しする。 */
const mark = (name: string, on: boolean) => document.documentElement.classList.toggle(name, on);

export function Shell(props: ShellProps) {
  const { place, pin, setPin } = props;
  const layout = useLayout();
  const entry = useEntry();
  const beside = layout.dockable && pin;
  const thin = layout.docked && !beside;
  const drawerOpen = entry.layer === "drawer" && !beside;

  // 幅の形の印は描く前に付ける（描いた後に測る所がある）
  useLayoutEffect(() => {
    mark("den-dock", layout.docked);
    mark("den-thin", thin);
    mark("den-slim", layout.docked && !layout.dockable);
    mark("den-one", !layout.wide);
  }, [layout, thin]);
  // den-dock か den-thin が替わった描画では、ドロワーと板の動きを 2 フレーム止める。列の数だけが替わっても止め直さない。
  // 2 フレームの間にもう一度替われば、後始末で止めたのを戻してから止め直す（止めたまま残さない）
  const [still, setStill] = useState(false);
  const placed = useRef<{ dock: boolean; thin: boolean } | null>(null);
  useLayoutEffect(() => {
    const was = placed.current;
    placed.current = { dock: layout.docked, thin };
    if (!was) return;
    setStill(true);
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setStill(false));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
      setStill(false);
    };
  }, [layout.docked, thin]);

  // 一覧を並べた（beside）ら、重ねて出していたときの層を外す（☰ で重ねた一覧が開かず、戻るの先も減らさない）。外すのはここだけにする
  useEffect(() => {
    if (beside && entry.layer === "drawer") closeLayer();
  }, [beside, entry.layer]);

  /** ☰。並べている一覧は、固定を外して閉じる。ほかは、本文の上に重ねて開く・閉じる。 */
  const toggleList = () => {
    if (beside) setPin(false);
    else if (drawerOpen) closeLayer();
    else openLayer();
  };
  /** 一覧の見出しのピン。固定を外したら、一覧は重ねて出したままにする（閉じるのは ☰ か外の押下）。 */
  const togglePin = () => {
    if (beside) {
      setPin(false);
      openLayer();
    } else {
      // 重ねていた層は、並べた後に外す（上の effect）
      setPin(true);
    }
  };
  /**
   * レールの項目か一覧の行を押した。新しいタブで開く操作（修飾キー）はブラウザに任せる。今の表示と同じなら、レールの項目は ☰ と同じく一覧を開閉し、一覧の行は重ねた一覧を閉じる。
   * ほかは、その表示へ移って履歴に積む（重ねた一覧は閉じる）。設定の画面を開いていれば、今の表示と同じでも設定の画面を閉じて、その表示に戻る。
   */
  const onNav = (e: MouseEvent<HTMLAnchorElement>, to: Place, toggle: boolean) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (to.view === place.view && to.repo === place.repo) {
      if (entry.settings) return closeSettings();
      if (toggle) toggleList();
      else closeLayer();
      return;
    }
    go(urlOf(to.repo, to.view));
  };

  // Esc で重ねた一覧を閉じる（設定のメニューを開いていれば、メニューが先に受けて閉じる）
  useEffect(() => {
    if (!drawerOpen) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isComposing(e)) return;
      // 受けたら preventDefault して、記録の詳細（Record.tsx）に 2 つ目を閉じさせない
      e.preventDefault();
      closeLayer();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [drawerOpen]);

  const shell: ShellState = { layout, docked: layout.docked, drawerOpen, inbox: props.inbox, toggleList };
  return (
    <ShellContext.Provider value={shell}>
      <div className={styles.layout}>
        <Drawer
          place={place}
          axis={props.axis}
          axisRepo={props.axisRepo}
          repos={props.repos}
          support={props.support}
          inbox={props.inbox}
          server={props.server}
          client={props.client}
          dockable={layout.dockable}
          beside={beside}
          thin={thin}
          open={drawerOpen}
          still={still}
          onMenu={toggleList}
          onPin={togglePin}
          onClose={closeLayer}
          onNav={onNav}
          onReload={props.onReload}
          onLogout={props.onLogout}
        />
        <div className={styles.col}>
          <div className={styles.main}>
            <main id="view" className={styles.view} aria-label={place.repo ?? "ホーム"}>
              {props.children}
              {props.down ? <Banner updatedAt={props.updatedAt} retry={props.retry} /> : null}
            </main>
          </div>
          {props.tabs ? <footer className={styles.bar} id="statusbar" aria-label="状態">{props.tabs}</footer> : null}
        </div>
      </div>
    </ShellContext.Provider>
  );
}

/**
 * ヘッダーのバー。左端に「☰」（レールを並べていない幅だけ。通知があれば右上にその数）、見出し、右に children。
 * 1 列の幅では、バーはどれも 72px にする（設定の画面のバーと「‹」で戻るバーも）。
 */
export type HeadProps = {
  title: ReactNode;
  /** 「☰」を置かない（マージ権を設定している間の一覧のバー）。 */
  noMenu?: boolean;
  /** 「☰」に id（drawerBtn）を付けるか。1 列で列を横に並べるときは、見えている列のバーにだけ付ける。 */
  live?: boolean;
  /**
   * 列の中のバー（列を並べる幅のイシューの一覧と詳細の列）。列の左右の 6px と合わせて、左 4px・右 8px に置く。
   * detail は詳細の列のバーで、左右を列の中身の余白（20px）にそろえる。
   */
  column?: "list" | "detail";
  /** 見出しの字の形（マージ権を設定している間の「マージ権」）。 */
  strong?: boolean;
  /** 列を並べる幅で、右の余白を 8px にする（右端に丸いボタンを置く通知・リポジトリ・レポートの画面のバー）。1 列ではほかのバーと同じ 16px。 */
  tight?: boolean;
  /** 見出しを h1 でなく、ただの字にする（1 列で横に並べた、一覧のほかの列）。 */
  plain?: boolean;
  /** 設定の画面のバー。どの幅でも左 4px・右 8px に置き、見出しは 500 の太さにする。左端には lead の「‹」を置く。 */
  edge?: boolean;
  /** 「☰」の代わりに左端に置くもの（1 列のレポートの中身の「‹」）。置くと「☰」は出さない。 */
  lead?: ReactNode;
  testId?: string;
  children?: ReactNode;
};

/** 「☰」。一覧（ドロワー）を開け閉めする。live なら id（drawerBtn）を付ける。レールを並べる幅では出さない（null）。 */
export function DrawerButton({ live = true }: { live?: boolean }) {
  const { docked, drawerOpen, inbox, toggleList } = useShell();
  const label = "一覧を開く";
  if (docked) return null;
  return (
    <button type="button" className={styles.menu} id={live ? "drawerBtn" : undefined} aria-controls="drawer" aria-expanded={drawerOpen} aria-label={`${label}${inbox ? `（通知 ${inbox} 件）` : ""}`} title={label} onClick={toggleList}>
      <ListIcon />
      {inbox ? <span className={styles.badge} aria-hidden="true">{inbox > 99 ? "99+" : inbox}</span> : null}
    </button>
  );
}

export function Head({ title, noMenu = false, live = true, column, strong = false, tight = false, plain = false, edge = false, lead, testId = "head", children }: HeadProps) {
  const { docked } = useShell();
  const menu = !docked && !noMenu && !lead;
  const Title = plain ? "div" : "h1";
  return (
    <div className={[styles.head, !menu && styles.nomenu, column === "list" && styles.inList, column === "detail" && styles.inDetail, tight && styles.tight, edge && styles.edge].filter(Boolean).join(" ")} data-testid={testId}>
      {lead ?? (menu ? <DrawerButton live={live} /> : null)}
      {/* 字だけの見出しは、右に置いたもの（「🛟 サポート」など）の手前で止め、残りの幅に収まらなければ「…」で縮める */}
      <Title className={[styles.title, strong && styles.strong].filter(Boolean).join(" ")}>{typeof title === "string" ? <span className={styles.titleText}>{title}</span> : title}</Title>
      {children}
    </div>
  );
}

/**
 * ヘッダーのバーの下に、中身を置くカード。画面の中身はまだ置かない（各画面の issue で置く）。
 * - full: 1 枚のカードを幅いっぱいに置く（通知・リポジトリ・レポート・担当）
 * - split: 列を並べる幅では、一覧のカード（列は 400px）と詳細のカードを並べる（イシュー）。1 列では一覧のカードだけ
 */
export function Pane({ label, shape = "full", children }: { label: string; shape?: "full" | "split"; children?: ReactNode }) {
  const { layout } = useShell();
  if (!layout.wide || shape === "full") {
    return (
      <section className={styles.pane} aria-label={label}>
        <div className={styles.card} data-testid="pane">{children}</div>
      </section>
    );
  }
  return (
    <section className={`${styles.pane} ${styles.cols}`} aria-label={label}>
      <div className={styles.list}>
        <div className={styles.card} data-testid="pane">{children}</div>
      </div>
      <div className={styles.detail}>
        <div className={styles.card} data-testid="pane-detail" />
      </div>
    </section>
  );
}

/** 下のタブの 1 つ。disabled は、押した先の画面がまだないなどで押せないタブ（選ばない）。 */
export type Tab = { key: string; icon: ReactNode; label: ReactNode; disabled?: boolean };

/** 下のタブのバー。selected は選んでいるタブの key。away なら、バーを下へ隠して押せなくする（1 列のイシューの一覧を一番下まで出したとき）。id はタブの並びの id。 */
export function TabBar({ label, tabs, selected, onSelect, away = false, id, tabId = id, controls, after }: {
  label: string;
  tabs: Tab[];
  selected: string;
  onSelect: (key: string) => void;
  away?: boolean;
  id?: string;
  /** タブの id の頭（<頭>-<key>）。 */
  tabId?: string;
  /** タブが替える要素の id（aria-controls）。 */
  controls?: string;
  /** タブの並びの右端に、タブと一緒に横へ送るボタン（担当の「＋」）。タブではないので、tablist の外に置く。 */
  after?: ReactNode;
}) {
  const list = (
    <div className={after ? styles.set : styles.tabs} role="tablist" aria-label={label} id={id}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={tabId ? `${tabId}-${t.key}` : undefined}
          className={styles.tab}
          aria-selected={!t.disabled && t.key === selected}
          aria-disabled={t.disabled || undefined}
          aria-controls={controls}
          onClick={t.disabled ? undefined : () => onSelect(t.key)}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
  return (
    <div className={away ? `${styles.sb} ${styles.away}` : styles.sb} inert={away || undefined} data-away={away || undefined}>
      {after ? (
        <div className={styles.tabs}>
          {list}
          {after}
        </div>
      ) : (
        list
      )}
    </div>
  );
}

const MIN = 60_000, H = 60 * MIN, D = 24 * H;
/** 時刻 t がどれだけ前か。 */
export function rel(t: number | null, now = Date.now()): string {
  if (t === null) return "活動なし";
  const d = now - t;
  if (d < MIN) return "たった今";
  if (d < H) return `${Math.floor(d / MIN)}分前`;
  if (d < D) return `${Math.floor(d / H)}時間前`;
  return `${Math.floor(d / D)}日前`;
}

/** つながらないときの帯。どの画面でも本文の後ろに置き、画面の下に浮かべる。帯が出ている間はトースト（Toast.tsx）を帯の上に上げるので、data-banner を目印にする。「読み直す」は待たずにつなぎ直す。人格の一覧を一度も読めていなければ（updatedAt が null）、表示の時刻を書かない。 */
function Banner({ updatedAt, retry }: { updatedAt: number | null; retry: () => void }) {
  return (
    <div className={styles.vbanner} data-testid="banner" data-banner="">
      <div className={styles.banner} role="status">
        <span>{updatedAt === null ? "den から応答がありません。" : `den から応答がありません。表示は${rel(updatedAt)}の状態です。`}</span>
        <button type="button" className={styles.retry} onClick={retry}>読み直す</button>
      </div>
    </div>
  );
}
