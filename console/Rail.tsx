// 左のドロワー。レール（ホーム・通知・リポジトリ・イシュー・担当・レポート、サポートと設定）と、リポジトリの一覧と、一覧の最後のバージョンの表。
// レールだけを並べているとき（den-thin）は、板の後ろに並べたレール（dock）を置き、板を閉じている間はそちらを押す。id は今押せる側のレールにだけ付ける。
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Place, type View, isAxis, urlOf } from "./address.ts";
import { type Build, type Persona, STATE_LABEL, isOn } from "./den.ts";
import { openSettings } from "./history.ts";
import { type RepoRow, rowsOf } from "./data.ts";
import { openFilter } from "./filter-nav.ts";
import {
  BellIcon, BuoyIcon, CloudIcon, DocIcon, DoorIcon, FolderIcon, FunnelIcon, GearIcon, HomeIcon, IssueIcon, ListIcon, MembersIcon, PcIcon, PinIcon, PromptIcon, ReloadIcon, SyncIcon, TalkIcon,
} from "./icons.tsx";
import { StateDot } from "./StateDot.tsx";
import { useSupportCtl } from "./support-data.ts";
import styles from "./Rail.module.css";

/** レールの項目。上から順に並べる。low は、日々の作業では開かないので、上の組から外してサポートのすぐ上に置く。 */
const ITEMS: { view: View; label: string; icon: ReactNode; low?: boolean }[] = [
  { view: "home", label: "ホーム", icon: <HomeIcon /> },
  { view: "inbox", label: "通知", icon: <BellIcon /> },
  { view: "repos", label: "リポジトリ", icon: <FolderIcon /> },
  { view: "issues", label: "イシュー", icon: <IssueIcon /> },
  { view: "members", label: "担当", icon: <MembersIcon /> },
  { view: "report", label: "レポート", icon: <DocIcon />, low: true },
];
/** 一覧の行に出す状態の丸の数の上限（2 段分）。11 人目からは出さない。 */
const DOTS_MAX = 10;

export type RailProps = {
  place: Place;
  /** 最後に見た軸。一覧の行はこの軸で開く。 */
  axis: View;
  /** 軸で出すリポジトリ（レールの軸の項目の行き先）。 */
  axisRepo: string | null;
  /** リポジトリの一覧の並び。人格の一覧がまだ届いていなければ null。 */
  repos: RepoRow[] | null;
  /** サポートの人格。一覧にいなければ null（レールの「サポート」を出さない）。 */
  support: Persona | null;
  inbox: number;
  /** den のバージョン（daemon.build）と、このコンソールのバージョン（window.DEN_BUILD）。 */
  server: Build | null;
  client: Build | null;
  /** 一覧を並べられる幅か（見出しにピンを出す）、一覧をレールの右に並べているか、レールだけを並べているか、重ねて開いているか。 */
  dockable: boolean;
  beside: boolean;
  thin: boolean;
  open: boolean;
  /** ドロワーと板の動きを止めるか（並べ方が替わった描画）。 */
  still: boolean;
  onMenu: () => void;
  onPin: () => void;
  onClose: () => void;
  /** レールの項目か一覧の行を押した。toggle はレールの項目（今の表示をもう一度押したら一覧を開閉する）。 */
  onNav: (e: MouseEvent<HTMLAnchorElement>, to: Place, toggle: boolean) => void;
  onReload: () => void;
  onLogout: () => Promise<void>;
};

/** 左のドロワーと、後ろの暗い幕。 */
export function Drawer(props: RailProps) {
  const { beside, thin, open, still, onClose } = props;
  return (
    <>
      <aside id="drawer" data-testid="drawer" data-open={open || undefined} className={[styles.drawer, open && styles.open, still && styles.still].filter(Boolean).join(" ")} aria-label="画面とリポジトリの一覧">
        {thin ? <RailNav {...props} live={!open} dock /> : null}
        <div className={styles.sheet}>
          <RailNav {...props} live={!thin || open} />
          <section className={styles.list} id="navRepos" aria-label="リポジトリ">
            <div className={styles.head}>
              <h2>den</h2>
              {props.dockable ? (
                <button type="button" className={styles.pin} id="reposPin" aria-pressed={beside} aria-label="固定する" title={beside ? "固定を外す" : "固定する"} onClick={props.onPin}>
                  <PinIcon />
                </button>
              ) : null}
            </div>
            <div className={styles.scroll} id="dlist">
              <RepoList {...props} />
              <BuildTable server={props.server} client={props.client} onReload={props.onReload} />
            </div>
          </section>
        </div>
      </aside>
      <div id="scrim" data-testid="scrim" className={[styles.scrim, open && styles.open].filter(Boolean).join(" ")} onClick={onClose} />
    </>
  );
}

/**
 * レール。dock なら、レールだけを並べているときの板の後ろの、並べたレール（開いている間は板のレールが覆うので、押せず読み上げもしない）。
 * live なら id を付け、設定のメニューを持つ。
 */
function RailNav(props: RailProps & { live: boolean; dock?: boolean }) {
  const { live, dock, beside, open } = props;
  const supportCtl = useSupportCtl();
  const expanded = beside || open;
  const menuLabel = expanded ? "一覧を閉じる" : "一覧を開く";
  return (
    <nav className={[styles.rail, dock && styles.dock].filter(Boolean).join(" ")} aria-label="画面" inert={dock && !live ? true : undefined}>
      <button type="button" className={styles.menu} id={live ? "drawerMenu" : undefined} aria-controls="navRepos" aria-expanded={expanded} aria-label={menuLabel} title={menuLabel} onClick={props.onMenu}>
        <ListIcon />
      </button>
      <ul className={styles.items}>{ITEMS.filter((i) => !i.low).map((i) => <RailItem key={i.view} item={i} {...props} />)}</ul>
      <ul className={[styles.items, styles.low].join(" ")}>{ITEMS.filter((i) => i.low).map((i) => <RailItem key={i.view} item={i} {...props} />)}</ul>
      {props.support ? (
        <button type="button" className={styles.item} id={live ? "navSupport" : undefined} aria-haspopup="dialog" onClick={() => supportCtl?.open()}>
          <span className={styles.ic} aria-hidden="true"><BuoyIcon /></span>
          <span className={styles.lb}>サポート</span>
        </button>
      ) : null}
      {live ? <Settings onLogout={props.onLogout} /> : (
        <div className={styles.acct}>
          <span className={styles.setbtn}><GearIcon /><span>設定</span></span>
        </div>
      )}
    </nav>
  );
}

/** レールの項目。軸はレールの軸のリポジトリ、ほかは今のリポジトリのままで開く。通知には数のバッジ。 */
function RailItem({ item, live, place, axisRepo, inbox, onNav }: RailProps & { item: (typeof ITEMS)[number]; live: boolean }) {
  const { view, label, icon } = item;
  const n = view === "inbox" ? inbox : 0;
  const to = { repo: isAxis(view) ? axisRepo : place.repo, view };
  return (
    <li>
      <a className={styles.item} id={live ? `nav-${view}` : undefined} href={urlOf(to.repo, view)} data-nav-view={view} aria-current={view === place.view ? "page" : undefined} aria-label={n ? `${label}（${n} 件）` : label} onClick={(e) => onNav(e, to, true)}>
        <span className={styles.ic} aria-hidden="true">
          {icon}
          {n ? <span className={styles.badge}>{n > 99 ? "99+" : n}</span> : null}
        </span>
        <span className={styles.lb}>{label}</span>
      </a>
    </li>
  );
}

/** リポジトリの一覧。届く前と、リポジトリがないときは知らせを出す。 */
function RepoList({ repos, place, axis, onNav }: RailProps) {
  if (!repos || !repos.length) return <div className={styles.empty}>{repos ? "リポジトリはありません。" : "一覧はまだありません。"}</div>;
  return (
    <ul className={styles.repos}>
      {repos.map((r) => {
        const cur = isAxis(place.view) && r.repo === place.repo;
        const people = rowsOf(r.all);
        const wait = people.some((p) => p.awaiting_reply);
        const counts = Object.entries(STATE_LABEL).map(([key, label]) => [label, people.filter((p) => p.state === key).length] as const).filter(([, n]) => n).map(([label, n]) => `${label} ${n}`);
        return (
          <li key={r.repo}>
            <a
              className={[styles.row, people.some(isOn) ? "" : styles.off].filter(Boolean).join(" ")}
              href={urlOf(r.repo, axis)}
              data-nav-repo={r.repo}
              aria-current={cur ? "page" : undefined}
              aria-label={`${r.main.display_name}（${[...counts, ...(wait ? ["返事待ち"] : [])].join("、")}）`}
              onClick={(e) => onNav(e, { repo: r.repo, view: axis }, false)}
            >
              <span className={styles.emoji} aria-hidden="true">{r.main.emoji}</span>
              <span className={styles.name}>{r.main.display_name}</span>
              {wait ? <span className={styles.wait} aria-hidden="true"><BellIcon /></span> : null}
              <span className={styles.dots} aria-hidden="true">
                {people.slice(0, DOTS_MAX).map((p) => <StateDot key={p.id} state={p.state} />)}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** バージョンの日時。`M/D HH:mm`。 */
function builtAt(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const commitOf = (b: Build | null) => (b && typeof b.commit === "string" && b.commit ? b.commit : null);

/**
 * 一覧の一番最後に置くバージョンの表。1 行目は den（daemon.build）、2 行目はこのコンソール（window.DEN_BUILD）と読み直しのアイコン。
 * バージョンのない側は行ごと出さない。どちらもなければ表を出さない。
 */
function BuildTable({ server, client, onReload }: { server: Build | null; client: Build | null; onReload: () => void }) {
  const rows = [
    { key: "server", build: server, icon: <CloudIcon />, name: "サーバー（den）", reload: false },
    { key: "client", build: client, icon: <PcIcon />, name: "クライアント（このコンソール）", reload: true },
  ].filter((r) => commitOf(r.build));
  if (!rows.length) return null;
  return (
    <div className={styles.build} id="dbuild">
      <table aria-label="バージョン">
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row"><span className={styles.bic} role="img" aria-label={r.name} title={r.name}>{r.icon}</span></th>
              <td><code>{r.build!.commit}</code></td>
              <td>{typeof r.build!.built_at === "number" ? builtAt(r.build!.built_at) : ""}</td>
              <td className={styles.rl}>
                {r.reload ? (
                  <button type="button" className={styles.rlbtn} id="reloadPanel" aria-label="読み直す" title="読み直す" onClick={onReload}>
                    <ReloadIcon />
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * レールの一番下の「⚙ 設定」とメニュー。押すと、メニューを真上に開く。項目は上から「ログアウト」、区切りの線、「保存とバックアップ」「ログフィルター」「コマンドフィルター」「会議と共有のメモリ」。
 * どの項目も、本文の代わりに設定の画面を開く（history.ts の openSettings。フィルターの画面は filter-nav.ts の openFilter）。
 * ログアウトを送っている間は、ログアウトを押せない。
 * 外を押すか Esc で閉じる。
 */
function Settings({ onLogout }: { onLogout: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>("#acctbtn")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  const logout = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onLogout();
    } finally {
      setBusy(false);
    }
  };
  /** 設定の画面を開く項目。押したらメニューを閉じて開く。 */
  const page = (id: string, icon: ReactNode, text: string, run: () => void) => (
    <button type="button" role="menuitem" id={id} onClick={() => { setOpen(false); run(); }}>{icon}<span>{text}</span></button>
  );
  return (
    <div className={styles.acct} id="dacct" ref={box}>
      <button type="button" className={styles.setbtn} id="acctbtn" aria-haspopup="menu" aria-expanded={open} aria-controls="acctmenu" onClick={() => setOpen(!open)}>
        <GearIcon />
        <span>設定</span>
      </button>
      <div className={styles.acctMenu} id="acctmenu" role="menu" aria-label="設定" hidden={!open}>
        <button type="button" role="menuitem" id="logout" aria-disabled={busy ? "true" : undefined} onClick={logout}>
          <DoorIcon />
          <span>ログアウト</span>
        </button>
        <div className={styles.sep} role="separator" />
        {page("openStore", <SyncIcon />, "保存とバックアップ", () => openSettings("store"))}
        {page("openLogFilter", <FunnelIcon />, "ログフィルター", () => openFilter("log"))}
        {page("openFilter", <PromptIcon />, "コマンドフィルター", () => openFilter("custom"))}
        {page("openMeeting", <TalkIcon />, "会議と共有のメモリ", () => openSettings("meeting"))}
      </div>
    </div>
  );
}
