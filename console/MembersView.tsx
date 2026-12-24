// リポジトリの担当の画面（/r/<短縮名>?view=members）。全員のログを 1 人 1 列で横に並べる。
// - 列はメイン、オンラインの担当、オフラインの担当の順（並びは出している間は変えない）。日記を待っている増やしも、列の場所に待っていることを出す。
// - 記録はリポジトリ 1 つ分をまとめて受け（members-data.ts の useTeam）、人格ごとに分けて出す。項目の描画は MemberStream.tsx。
// - 列を並べる幅では、左端にリポジトリの記録と全体の記録の列（出来事の列）を置き、一覧を並べられる幅とレールを並べない幅では、横にスクロールしても左に残す。
//   一番右の列の後ろに「＋」（担当を増やす）を置く。
// - 全部の列に、出来事の列の記録から決めた同じ時刻の点線を入れ、どの列をスクロールしても点線をそろえる（align.ts）。
// - 1 列の幅では、1 人ずつ画面の幅いっぱいに出す。左右に払うか、下のタブ（MemberTabs）を押して替える。出来事の列は出さず、点線の下にその時刻の出来事を書く。
// - 一番古い記録の近くまで戻したら、古い記録を全部の列にまとめて読み足す。列が画面の高さに足りなければ、自分から読み足す（FILL_MAX 回まで）。
import { type MutableRefObject, type ReactNode, type TouchEvent, type UIEvent, type WheelEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button as AriaButton } from "react-aria-components";
import { MERGE_MODES } from "./apply.js";
import { MODEL_CHOICES, profileModelName } from "./models.js";
import { recentItems } from "./recent.js";
import { type Aligner, type Carried, createMembersAlign, createMembersOne } from "./align.ts";
import { type FullQuestion, type Merge, type Persona, type PersonaList, type Rec, STATE_LABEL, isOn, keys } from "./den.ts";
import { useQuestions } from "./home-data.ts";
import { TAG_ORDER, type Timeline, people } from "./home-model.ts";
import { ChevronIcon, ExtIcon, KeyIcon, PlusIcon, RightIcon, type Tag } from "./icons.tsx";
import { type FlagOver, useFlags, useMergeMode, usePersonaRun, useSessions, useTeam } from "./members-data.ts";
import {
  type Line,
  type Wait,
  PERSONA_ACTS,
  STATE_ACT,
  type Split,
  type StreamItem,
  fullName,
  keepOrder,
  memberQuestions,
  memberRows,
  noneText,
  roleLabel,
  rowId,
  splitTeam,
  splitsOf,
  streamItems,
  waitText,
  weave,
} from "./members-model.ts";
import { failedText as failedOf, useMergeStep } from "./work-data.ts";
import { normMerge } from "./work.ts";
import { Card } from "./Card.tsx";
import { FeedFilter, FeedItems, feedLabel } from "./FeedFilter.tsx";
import { Menu, MenuItem, MenuSeparator, Submenu } from "./Menu.tsx";
import { MemberStream } from "./MemberStream.tsx";
import { Spin } from "./Spin.tsx";
import { StopBand } from "./StopBand.tsx";
import { StateDot } from "./StateDot.tsx";
import { DrawerButton, TabBar, useShell } from "./Shell.tsx";
import { type Draft, EMPTY_DRAFT, RetireDialog, SplitSheet } from "./TeamSheet.tsx";
import { HomeContext, type HomeCtx, useAsk } from "./Timeline.tsx";
import { useRecord } from "./Record.tsx";
import { useDrift, useTouching } from "./touch.ts";
import { toast } from "./Toast.tsx";
import type { Key } from "react-aria-components";
import styles from "./MembersView.module.css";

/** 一番古い記録からこの距離まで戻したら、古い記録を読み足す。指で勢いよく送っても、端に着く前に届くだけ取る。 */
const OLDER_AT = 900;
/** 上の端で指をこの距離まで下へ引いたら、古い側へ送ろうとしたとみなす。 */
const PULL_MIN = 10;
/** 列が埋まるまで自分から読み足す回数の上限。長く動いていない人格の列のために、さかのぼり続けない。 */
const FILL_MAX = 5;
/** 横の動きが止まったとみなす間（ms）。 */
const SLIDE = 150;

const NONE: Rec[] = [];

export type MembersProps = {
  list: PersonaList | undefined;
  linked: boolean;
  repo: string;
  /** 1 列の幅で選んでいる列の id と、その替え方。一覧にいなければ、同じ順番の列（なければ最後の列）。 */
  memberOn: string | null;
  setMemberOn: (id: string) => void;
  /** 見せるよう頼まれた人格（アドレスの member）。列を並べる幅では、描いた後にその列を左端に出す。 */
  want: string | null;
  /** 頼みの印（頼んだ列と、移った回数。App.tsx）。替わったら（移って同じ列を頼み直したときも）、頼まれた列に 1 度だけ寄せる。 */
  wantAt: string;
  /** 担当を増やすシートを開いているか（1 列では下のタブの「＋」が開く）。 */
  sheet: boolean;
  setSheet: (open: boolean) => void;
};

/** 並びの状態。ids は出している列の並び、at は 1 列で出している列の順番。リポジトリが替わったら作り直す。 */
type Order = { repo: string; ids: string[]; at: number };

/** 列の並び。担当の画面（MembersView）を出している間だけ持ち、下のタブ（MemberTabs）と分け合う。 */
let order: Order | null = null;

/** 列の並び（出している間は保つ）と、1 列で出す列の id。 */
function useRows(personas: Persona[], splits: unknown, repo: string, memberOn: string | null) {
  if (!order || order.repo !== repo) order = { repo, ids: [], at: 0 };
  const now = order;
  const rows = keepOrder(now.ids, memberRows(personas, splits, repo));
  const shown = rows.find((e) => rowId(e) === memberOn) ?? rows[Math.min(now.at, rows.length - 1)];
  const on = shown ? rowId(shown) : null;
  if (on) now.at = rows.findIndex((e) => rowId(e) === on);
  return { rows, on };
}

export function MembersView({ list, linked, repo, memberOn, setMemberOn, want, wantAt, sheet, setSheet }: MembersProps) {
  const { layout } = useShell();
  const one = !layout.wide;
  const personas = list?.personas ?? [];
  const who = useMemo(() => people(personas), [personas]);
  const main = personas.find((p) => p.repo === repo && !p.role) ?? null;
  const team = useTeam(repo);
  const client = useQueryClient();
  const questions = useQuestions(list);
  const [tags, setTags] = useState<Tag[]>(TAG_ORDER);
  const ask = useAsk(linked);
  const mergeStep = useMergeStep(toast);
  // 記録の行と吹き出しを押すと、記録の詳細を開く（Record.tsx）。詳細に出している行と吹き出しに色を付ける
  const record = useRecord();
  const ctx: HomeCtx = { who, onOpen: record.open, picked: record.at, ask, merge: mergeStep };

  // 記録を分ける。記録が替わったときだけ分け直し、点線が同じなら前の並びを使う
  const events = team.data?.events ?? null;
  const split = useRef<{ events: Rec[] | null; split: Split } | null>(null);
  if (!split.current || split.current.events !== events) split.current = { events, split: splitTeam(events ?? NONE, split.current?.split ?? null) };
  const { by, shared, lines } = split.current.split;
  const more = !!team.data?.more;
  const since = more && events?.length ? events[events.length - 1]!.at : -Infinity;
  const shown = useRef(new Set<string>()).current;

  const splits = list?.daemon?.splits;
  const { rows, on } = useRows(personas, splits, repo, memberOn);
  const waits = splitsOf(splits, personas, repo);
  const flags = useFlags(events ?? NONE, toast);
  const persona = usePersonaRun();
  const merge = useMergeMode();

  // 出すのをやめたら、列の並びを忘れる
  useEffect(() => () => void (order = null), []);

  // 担当を増やすシートと、おいとまの確認
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [retire, setRetire] = useState<string | null>(null);
  // 書きかけは増やす先のメインごと。前に開いたシートとメインが変わったら空にする
  const mainId = main?.id ?? null;
  useEffect(() => {
    if (sheet && mainId && draft.main !== mainId) setDraft({ ...EMPTY_DRAFT, main: mainId });
  }, [sheet, mainId, draft.main]);
  const openSheet = () => setSheet(true);
  const closeSheet = () => {
    setSheet(false);
    requestAnimationFrame(() => document.getElementById("memberAdd")?.focus({ preventScroll: true }));
  };
  const retiring = retire ? personas.find((p) => p.id === retire && p.role && p.state === "offline") ?? null : null;
  // 担当がオフでなくなって閉じたら、頼みも忘れる（またオフになっても、ひとりでに開かない）
  if (retire && !retiring) setRetire(null);

  /** 人格の操作（ひと眠り・オンにする・オフにする・おいとま）。終えたら知らせ、失敗したら理由を知らせる。 */
  const act = (kind: string, p: Persona) => {
    const a = PERSONA_ACTS[kind];
    if (!a) return;
    const call = persona.run({ tool: kind, id: p.id, input: { id: p.id } });
    if (!call) return;
    const done = a.done(fullName(p), p);
    call.then(() => toast(done), (error) => toast(failedOf(error, a.what)));
  };
  /** モデルを替える。今の指定と同じなら送らない。選んだだけで済むので、失敗したときだけ知らせる。 */
  const setModel = (p: Persona, model: string) => {
    if ((p.model ?? "") === model) return;
    persona.run({ tool: "set_model", id: p.id, input: { id: p.id, model: model || null } })?.catch((error) => toast(failedOf(error, "モデルの変更")));
  };

  // ---------- 列の縦の位置 ----------
  const rootRef = useRef<HTMLDivElement | null>(null);
  const shownFlow = useCallback(() => (rootRef.current?.querySelector<HTMLElement>(`[data-member="${CSS.escape(onRef.current ?? "")}"] [data-flow]`) ?? null), []);
  const onRef = useRef(on);
  onRef.current = on;
  const aligns = useRef<{ many: Aligner; one: Aligner } | null>(null);
  if (!aligns.current) aligns.current = { many: createMembersAlign(() => rootRef.current), one: createMembersOne(() => rootRef.current, shownFlow) };
  const align = one ? aligns.current.one : aligns.current.many;
  // 描く前の列の位置（描いた後に合わせる）。DOM を書き換える前に読む
  const was = useRef<unknown>(null);
  const carried = useRef<Carried | null>(null);
  const oneWas = useRef(one);
  if (oneWas.current !== one) {
    // 幅が変わって列の並びを作り直す。見ていた位置を覚えて次の形へ引き継ぐ
    const prev = oneWas.current ? aligns.current.one : aligns.current.many;
    const el = shownFlow() ?? rootRef.current?.querySelector<HTMLElement>("[data-col] [data-flow]") ?? null;
    if (el) carried.current = prev.carry(el) ?? carried.current;
    oneWas.current = one;
    was.current = null;
  } else {
    was.current = rootRef.current?.isConnected ? align.before() : null;
  }

  // ---------- 古い記録の読み足し ----------
  const fills = useRef({ n: 0, repo, gen: team.data?.gen, events: null as Rec[] | null, tags: tags as readonly Tag[] });
  const busy = team.isFetching || team.olderBusy;
  const older = useCallback(() => {
    if (busy) return Promise.resolve(null);
    return team.older();
  }, [team, busy]);
  const fill = () => {
    const f = fills.current;
    // リポジトリを替えるか、記録を置き換える（gen。den が送り直したときも）か、絞り込みを替えたら数え直す
    const gen = team.data?.gen;
    if (f.repo !== repo || f.gen !== gen || f.tags !== tags || (f.events === null) !== (events === null)) Object.assign(f, { n: 0, repo, gen, events, tags });
    // 数えるのは、本当に読み始めるときだけ
    if (f.n >= FILL_MAX || !more || busy || !team.canOlder() || !align.short()) return;
    f.n++;
    void older();
  };

  // 描いた後に列の位置を合わせ、選んでいる列を画面に合わせる
  // 頼まれた列（?member=）。同じ描画の layout effect で寄せられるよう、頼みの印が替わった描画の中で入れる
  const wanted = useRef<string | null>(null);
  const asks = useRef<string | null>(null);
  if (asks.current !== wantAt) {
    asks.current = wantAt;
    wanted.current = want;
  }
  // 1 列で選ぶ列にも当てる。当てるのは頼みが替わったときだけ（広い画面と 1 列を行き来しても、選んだ列を戻さない）
  // 今の形（effect の依存にしない。形を替えても当て直さない）
  const oneNow = useRef(one);
  oneNow.current = one;
  useEffect(() => {
    if (!want) return;
    setMemberOn(want);
    // 1 列では選んだ列にしたので、頼みは済んだ（広げたときに、払って選んだ列でなく頼まれた列に寄せない）
    if (oneNow.current) wanted.current = null;
    // 頼みの印が替わったときだけ当てる（want は印に入っている）
  }, [wantAt, setMemberOn]);
  useLayoutEffect(() => {
    const from = carried.current;
    carried.current = null;
    if (!align.settle(was.current, from, shownFlow())) return;
    // 頼まれた列か、形を替えた後の列を左端に出す
    const id = wanted.current ?? (from && !one ? on : null);
    if (id && !one) {
      const el = rootRef.current?.querySelector<HTMLElement>(`[data-member="${CSS.escape(id)}"]`);
      if (el) {
        wanted.current = null;
        if (el === rootRef.current?.querySelector("[data-member]")) rootRef.current!.scrollTo({ left: 0, behavior: "instant" });
        else el.scrollIntoView({ block: "nearest", inline: "start", behavior: "instant" });
      }
    }
    fill();
  });
  // 大きさが変わったら合わせ直す。見張りは 1 つを持ち続け、列の並び（か形）が替わったときだけ見張る要素を替える
  const alignNow = useRef(align);
  alignNow.current = align;
  const sizes = useRef<ResizeObserver | null>(null);
  const colKeys = `${one} ${rows.map(rowId).join(" ")}`;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    sizes.current ??= new ResizeObserver(() => alignNow.current.settle());
    const o = sizes.current;
    o.disconnect();
    for (const el of root.querySelectorAll("[data-flow], [data-flow] > *")) o.observe(el);
  }, [colKeys]);
  useEffect(() => () => sizes.current?.disconnect(), []);

  // ---------- 列のスクロール ----------
  // スクロールで読んでも増えなかったときの、手元の一番古い記録の seq。次に指を置くまで読み直さない
  const asked = useRef<number | null>(null);
  const finger = useRef<{ x: number; y: number } | null>(null);
  // 描いた時点の値でなく、今の一番古い記録を見る
  const oldestNow = () => {
    const now = client.getQueryData<Timeline>(keys.repo(repo))?.events;
    return now?.[now.length - 1]?.seq ?? null;
  };
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!el.matches?.("[data-flow]")) return;
    const left = align.scrolled(el);
    const oldest = oldestNow();
    if (left === null || left >= OLDER_AT || oldest === null || asked.current === oldest) return;
    finger.current = null;
    void older().then((ok) => {
      if (ok && oldestNow() === oldest) asked.current = oldest;
    });
  };
  const flowOf = (e: { target: EventTarget }) => (e.target instanceof Element ? (e.target.closest("[data-flow]") as HTMLElement | null) : null);
  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    asked.current = null;
    const el = flowOf(e);
    if (el) align.hold(el);
    const t = el && e.touches.length === 1 ? e.touches[0]! : null;
    finger.current = t && { x: t.clientX, y: t.clientY };
    gesture.start(e);
  };
  // 触れている間の印（touch.ts）。全部の指が離れたら、列の縦の位置を合わせる所を放す
  const gesture = useTouching(() => alignNow.current.release());
  /** 上の端で、さらに古い側へ送ろうとした（ホイールは上へ、指は下へ）。位置が動かず scroll が来ないときも、古い記録を読めるようにする。 */
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = flowOf(e);
    if (!el) return;
    align.take(el);
    if (el.scrollTop > 0) return;
    if (-e.deltaY > Math.abs(e.deltaX)) void older();
  };
  const onTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    const el = flowOf(e);
    if (!el) return;
    align.take(el);
    if (el.scrollTop > 0) return;
    const t = e.touches[0];
    if (!finger.current || !t || e.touches.length !== 1) return;
    const down = t.clientY - finger.current.y;
    if (down < PULL_MIN || down <= Math.abs(t.clientX - finger.current.x)) return;
    finger.current = null;
    void older();
  };

  // ---------- 列 ----------
  // 緊急停止中の帯。列を並べる幅では出来事の列だけ、1 列では担当のそれぞれの列に出す
  const band = <StopBand daemon={list?.daemon} repo={repo} title={main?.display_name} />;
  const look = { ctx, one, band: one ? band : null, lines, shared, team: team.data ?? null, tags, flags, persona, merge, act, setModel, onRetire: setRetire, setTags };
  const said = useMemo(() => streamItems(`log:${repo}`, shared, [], lines, tags), [repo, shared, lines, tags]);
  const columns = rows.map((e) =>
    e.wait ? (
      <WaitColumn key={e.key} w={e.wait} said={one ? said : null} live={e.wait.id === on} personas={personas} look={look} />
    ) : (
      <MemberColumn
        key={e.key}
        p={e.p}
        events={by.get(e.p.id) ?? NONE}
        questions={questions.data}
        since={since}
        shown={shown}
        said={one ? said : null}
        live={e.p.id === on}
        main={main}
        look={look}
      />
    ),
  );
  const add = (
    <AriaButton className={styles.madd} id="memberAdd" aria-label="担当を増やす" aria-haspopup="dialog" isDisabled={!main} onPress={openSheet}>
      <PlusIcon />
    </AriaButton>
  );
  let view: ReactNode;
  if (one) {
    view = (
      <OneStrip rootRef={rootRef} keys={rows.map(rowId)} on={on} setOn={setMemberOn} onScroll={onScroll} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onWheel={onWheel}>
        {columns}
      </OneStrip>
    );
  } else {
    const pin = layout.dockable || !layout.docked;
    view = (
      <div
        ref={rootRef}
        className={[styles.cols, pin && styles.pin].filter(Boolean).join(" ")}
        id="mcols"
        data-testid="member-cols"
        onScrollCapture={onScroll}
        onTouchStartCapture={onTouchStart}
        onTouchMoveCapture={onTouchMove}
        onWheelCapture={onWheel}
      >
        {main ? (
          <section className={`${styles.col} ${styles.log}`} data-log={main.id} aria-label={`${main.display_name} の出来事`} data-testid="member-log">
            <div className={`${styles.mhead} ${styles.loghead}`} data-has-menu={!layout.docked || undefined}>
              <DrawerButton />
              <h1 className={styles.rtitle}>
                <span aria-hidden="true">{main.emoji}</span>
                <span className={styles.lname}>{main.display_name}</span>
              </h1>
              <span className={styles.pickwrap}>
                <FeedFilter tags={tags} onChange={setTags} id="feedPick" />
              </span>
            </div>
            {band}
            <Flow id={main.id} items={said} text={noneText(team.data ?? null, shared, tags)} over={flags.over} onFlag={flags.flag} />
          </section>
        ) : null}
        {columns}
        <div className={styles.tail}>{add}</div>
      </div>
    );
  }
  return (
    <HomeContext.Provider value={ctx}>
      {view}
      {main ? (
        <SplitSheet
          isOpen={sheet}
          onClose={closeSheet}
          onReopen={() => setSheet(true)}
          main={main}
          personas={personas}
          waits={waits}
          groups={list?.daemon?.groups}
          draft={draft}
          setDraft={setDraft}
          run={persona.run}
          busy={persona.busy}
        />
      ) : null}
      <RetireDialog
        p={retiring}
        main={main}
        wide={!one}
        busy={!!retiring && persona.busy.has(retiring.id)}
        onClose={() => {
          const id = retire;
          setRetire(null);
          requestAnimationFrame(() => document.getElementById(`personaPick-${id}`)?.focus({ preventScroll: true }));
        }}
        onRetire={(p) => {
          setRetire(null);
          act("retire", p);
        }}
      />
    </HomeContext.Provider>
  );
}


type Look = {
  ctx: HomeCtx;
  one: boolean;
  /** 見出しの下に出す緊急停止中の帯（列を並べる幅では null）。 */
  band: ReactNode;
  lines: Line[];
  shared: Rec[];
  team: { more: boolean } | null;
  tags: Tag[];
  setTags: (t: Tag[]) => void;
  flags: { over: FlagOver; flag: (seq: number, flagged: boolean, was: boolean) => void };
  persona: ReturnType<typeof usePersonaRun>;
  merge: ReturnType<typeof useMergeMode>;
  act: (kind: string, p: Persona) => void;
  setModel: (p: Persona, model: string) => void;
  onRetire: (id: string) => void;
};

/** 列の中身。縦にスクロールする箱（data-flow）と、縦の位置をそろえる余白を足す箱（最初の子）。記録がなければ文を出す。 */
function Flow({ id, items, empty = items.every((it) => it.kind === "line"), text, over, onFlag }: { id: string; items: StreamItem[]; /** 列の記録がない（点線の下に書いた出来事は数えない）。 */ empty?: boolean; text: string; over: FlagOver; onFlag: (seq: number, flagged: boolean, was: boolean) => void }) {
  return (
    <Card scroll className={styles.card}>
      <div className={styles.flow} data-flow="">
        <div className={styles.body}>
          {items.length ? <MemberStream id={id} items={items} over={over} onFlag={onFlag} /> : null}
          {empty ? <p className={styles.none}>{text}</p> : null}
        </div>
      </div>
    </Card>
  );
}

/** 担当の列。見出しは状態の丸・名前・「⌄」（人格のメニュー）と、右にマージ権のボタン。マージ権を変えられなかった理由は見出しのすぐ下に出す。 */
function MemberColumn({ p, events, questions, since, shown, said, live, main, look }: {
  p: Persona;
  events: Rec[];
  /** 全リポジトリの質問と、答え済み・取り下げを出す境（読んだ一番古い記録の時刻）、一度答えを待つカードとして出した質問。 */
  questions: FullQuestion[] | undefined;
  since: number;
  shown: Set<string>;
  said: StreamItem[] | null;
  live: boolean;
  main: Persona | null;
  look: Look;
}) {
  const { one, lines, tags, team, flags, merge } = look;
  const qs = useMemo(() => memberQuestions(questions ?? [], p.id, since, shown), [questions, p.id, since, shown]);
  const items = useMemo(() => {
    const own = streamItems(p.id, events, qs, lines, tags);
    return { all: said ? weave(own, said) : own, empty: own.every((it) => it.kind === "line") };
  }, [p.id, events, qs, lines, tags, said]);
  const error = merge.errorOf(p);
  return (
    <section
      className={[styles.col, one && styles.sec].filter(Boolean).join(" ")}
      data-col={p.id}
      data-member={p.id}
      data-off={!isOn(p) || undefined}
      aria-label={roleLabel(p)}
      role={one ? "tabpanel" : undefined}
      id={one ? `mpane-${p.id}` : undefined}
    >
      <div className={styles.mhead}>
        {one ? <DrawerButton live={live} /> : null}
        <PersonaHead p={p} main={main} look={look} />
        <MergePick p={p} look={look} />
      </div>
      {look.band}
      {error ? (
        <div className={styles.strip}>
          <p className={styles.merr} role="alert">
            {error}
          </p>
        </div>
      ) : null}
      <Flow id={p.id} items={items.all} empty={items.empty} text={noneText(team, events, tags)} over={flags.over} onFlag={flags.flag} />
    </section>
  );
}

/** 日記を待っている増やしの列。見出しに回るアイコンと担当の名前、中身に「<引き継ぎ元> の日記を待っています」。 */
function WaitColumn({ w, said, live, personas, look }: { w: Wait; said: StreamItem[] | null; live: boolean; personas: Persona[]; look: Look }) {
  const items = useMemo(() => {
    const own = streamItems(`wait:${w.id}`, NONE, [], look.lines, look.tags);
    return { all: said ? weave(own, said) : own, empty: own.every((it) => it.kind === "line") };
  }, [w.id, look.lines, look.tags, said]);
  return (
    <section
      className={[styles.col, look.one && styles.sec].filter(Boolean).join(" ")}
      id={look.one ? `mpane-${w.id}` : `wait-${w.id}`}
      data-member={w.id}
      aria-label={w.name}
      role={look.one ? "tabpanel" : undefined}
    >
      <div className={styles.mhead}>
        {look.one ? <DrawerButton live={live} /> : null}
        <Spin className={styles.spin} />
        <h2 className={styles.mname}>{w.name}</h2>
      </div>
      {look.band}
      <Flow id={w.id} items={items.all} empty={items.empty} text={waitText(w, personas)} over={look.flags.over} onFlag={look.flags.flag} />
    </section>
  );
}

/**
 * 列の見出しの人格の名前と、人格のメニュー。状態の丸・名前・「⌄」をまとめて 1 つのボタンにし、名前を押してもメニューを開く。1 列のメインはリポジトリの絵文字と名前。
 * メニューは上から「チャットを開く ↗」「近日の記録 ›」「モデル ›」（1 列では「絞り込み ›」も）、区切り線、状態に応じた「ひと眠り」「オンにする」「オフにする」「おいとま」。
 * 稼働中のセッションがなければ「チャットを開く」を、前のセッションがなければ「近日の記録」を、押せない形で残す。
 */
function PersonaHead({ p, main, look }: { p: Persona; main: Persona | null; look: Look }) {
  const { one, persona, act, setModel, onRetire, tags, setTags } = look;
  const [open, setOpen] = useState(false);
  const sessions = useSessions(p.id, open);
  const recent = recentItems(sessions.data ?? []) as { key: string; name: string; url: string | null }[];
  const off = persona.busy.has(p.id);
  const said = <span className={styles.vhide}>{`（${STATE_LABEL[p.state] ?? p.state}）`}</span>;
  const name =
    one && !p.role ? (
      <span className={styles.rtitle} title={p.display_name}>
        <span aria-hidden="true">{p.emoji}</span>
        <span className={styles.lname}>{p.display_name}</span>
        {said}
      </span>
    ) : (
      <span className={styles.mname} title={roleLabel(p)}>
        {roleLabel(p)}
        {said}
      </span>
    );
  const chat = isOn(p) && typeof p.session_url === "string" && /^https?:\/\//i.test(p.session_url) ? p.session_url : null;
  const chosen = p.model ?? "";
  const defaultName = profileModelName(p.profile_model) as string | null;
  const modelValue = chosen ? MODEL_CHOICES.find((m: { key: string }) => m.key === chosen)?.label ?? chosen : defaultName ?? "既定";
  const a = STATE_ACT[p.state];
  const acts: ReactNode[] = [];
  if (p.state === "online") acts.push(<MenuItem key="ask_nap" id="ask_nap" isDisabled={off}>ひと眠り</MenuItem>);
  if (a) acts.push(<MenuItem key={a.act} id={a.act} isDisabled={off}>{a.label}</MenuItem>);
  if (p.role && p.state === "offline") acts.push(<MenuItem key="retire" id="retire" isDisabled={off}>おいとま</MenuItem>);
  const onAction = (key: Key) => {
    if (key === "chat") return;
    if (key === "retire") return onRetire(p.id);
    if (key === "ask_nap" || key === "turn_on" || key === "turn_off") act(String(key), p);
  };
  return (
    <h2 className={styles.bph}>
      <Menu
        label={fullName(p)}
        placement="bottom start"
        surface="persona"
        onAction={onAction}
        onOpenChange={setOpen}
        trigger={
          <AriaButton className={styles.bpname} id={`personaPick-${p.id}`}>
            <StateDot state={p.state} />
            {name}
            <span className={styles.bpchev} aria-hidden="true">
              <ChevronIcon />
            </span>
          </AriaButton>
        }
      >
        <MenuItem id="chat" textValue="チャットを開く" href={chat ?? undefined} target="_blank" rel="noopener" isDisabled={!chat}>
          <span className={styles.pml}>
            <span>チャットを開く</span>
            <ExtIcon />
          </span>
        </MenuItem>
        <Submenu
          label="近日の記録"
          item={
            <MenuItem id="recent" textValue="近日の記録" isDisabled={!recent.length}>
              <span className={styles.pml}>
                <span>近日の記録</span>
                <RightIcon />
              </span>
            </MenuItem>
          }
        >
          {recent.map((r) => (
            <MenuItem key={r.key} id={r.key} textValue={r.name} href={r.url ?? undefined} target="_blank" rel="noopener" isDisabled={!r.url}>
              <span className={styles.pml}>
                <span>{r.name}</span>
                <ExtIcon />
              </span>
            </MenuItem>
          ))}
        </Submenu>
        <Submenu
          label="モデル"
          selectionMode="single"
          selectedKeys={[chosen || "default"]}
          onAction={(key) => setModel(p, key === "default" ? "" : String(key))}
          item={
            <MenuItem id="model" textValue="モデル">
              <span className={styles.pml}>
                <span>モデル</span>
                <span className={styles.pmr}>
                  <span className={styles.pmv}>{modelValue}</span>
                  <RightIcon />
                </span>
              </span>
            </MenuItem>
          }
        >
          <MenuItem id="default" isDisabled={off} textValue="既定">
            {defaultName ? `既定（${defaultName}）` : "既定"}
          </MenuItem>
          <MenuSeparator />
          {MODEL_CHOICES.map((m: { key: string; label: string }) => (
            <MenuItem key={m.key} id={m.key} isDisabled={off}>
              {m.label}
            </MenuItem>
          ))}
        </Submenu>
        {one ? (
          <Submenu
            label="絞り込み"
            item={
              <MenuItem id="feed" textValue="絞り込み">
                <span className={styles.pml}>
                  <span>絞り込み</span>
                  <span className={styles.pmr}>
                    <span className={styles.pmv}>{feedLabel(tags)}</span>
                    <RightIcon />
                  </span>
                </span>
              </MenuItem>
            }
          >
            <FeedItems tags={tags} onChange={setTags} />
          </Submenu>
        ) : null}
        {acts.length ? <MenuSeparator /> : null}
        {acts}
      </Menu>
    </h2>
  );
}

/**
 * 列の見出しのマージ権のボタン「⚿ なし ⌄」とメニュー（「なし」「イシュー」「すべて」）。「イシュー」で件数があれば、鍵と件数だけを出す。
 * 押した値を先に出し、送っている間は選べない。素早く 2 度押しても 1 回だけ送る（members-data.ts の useMergeMode）。
 */
function MergePick({ p, look }: { p: Persona; look: Look }) {
  const { merge, persona } = look;
  const m = normMerge(merge.sending[p.id] ?? p.merge);
  const sending = !!merge.sending[p.id];
  const locked = sending || persona.busy.has(p.id);
  const mode = (MERGE_MODES.find((x: { key: string }) => x.key === m.mode) ?? { label: "なし" }).label as string;
  const n = m.mode === "issues" ? m.issues.length : 0;
  return (
    <span className={styles.pickwrap}>
      <Menu
        label="マージ権"
        surface="head"
        selectionMode="single"
        selectedKeys={[m.mode]}
        disallowEmptySelection
        onSelectionChange={(keys) => {
          const key = keys === "all" ? null : ([...keys][0] as Merge["mode"] | undefined);
          if (key) merge.choose(p, key, locked);
        }}
        trigger={
          <AriaButton className={styles.bpick} data-mode={m.mode} id={`mergePick-${p.id}`} aria-busy={sending || undefined} aria-label={`マージ権（${mode}${n ? ` ${n} 件` : ""}）`} data-testid="merge-pick">
            <KeyIcon />
            {n ? <span className={styles.mcount}>{n}</span> : <span>{mode}</span>}
            <span className={styles.bchev}>
              <ChevronIcon />
            </span>
          </AriaButton>
        }
      >
        {MERGE_MODES.map((x: { key: string; label: string }) => (
          <MenuItem key={x.key} id={x.key} isDisabled={locked && x.key !== m.mode}>
            {x.label}
          </MenuItem>
        ))}
      </Menu>
    </span>
  );
}

/**
 * 1 列の列の並び。列を画面の幅で横に並べ、横にスクロールして替える。止まった列を選び（setOn）、選んだ列がスクロールのほかで替わったら（下のタブ）、その列へ横に動かす。
 * 幅が変わったときと、初めて描いたときは、動かさずに合わせる（ホームの OneColumn と同じ決め方）。
 */
function OneStrip({
  rootRef,
  keys,
  on,
  setOn,
  children,
  ...events
}: {
  rootRef: MutableRefObject<HTMLDivElement | null>;
  keys: string[];
  on: string | null;
  setOn: (id: string) => void;
  children: ReactNode;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
  onTouchStart: (e: TouchEvent<HTMLDivElement>) => void;
  onTouchMove: (e: TouchEvent<HTMLDivElement>) => void;
  onWheel: (e: WheelEvent<HTMLDivElement>) => void;
}) {
  const aligned = useRef<{ w: number; key: string | null } | null>(null);
  const stop = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const going = useRef<string | null>(null);
  // 指を置いたときに選んでいた列。払っている間に列の並びが替わっても、この列から何列動いたかで止まった列を引く（ホームの OneColumn と同じ）
  const start = useRef<string | null>(null);
  // 触れている間の印（touch.ts）。指を置いている間は列に合わせ直さず、止まった列も選ばない。指を離したら、止まるのを待って選ぶ
  const touching = useTouching(() => waitStop());
  const drift = useDrift();
  const step = (el: HTMLElement) => el.clientWidth + (parseFloat(getComputedStyle(el).columnGap) || 0);
  const leftOf = (el: HTMLElement, key: string | null) => {
    const pane = key ? ([...el.children].find((c) => (c as HTMLElement).dataset.member === key) as HTMLElement | undefined) : undefined;
    return pane ? pane.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft : null;
  };
  const keep = useCallback(() => {
    const el = rootRef.current;
    if (!el || !el.clientWidth) return;
    const left = leftOf(el, on);
    if (left === null) return;
    const was = aligned.current;
    aligned.current = { w: el.clientWidth, key: on };
    if (Math.abs(el.scrollLeft - left) < 1 || going.current === on || touching.on) return;
    const slide = !!was && was.w === el.clientWidth && was.key !== on && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    going.current = slide ? on : null;
    // コードが動かす（下のタブなど）ので、指を置いたときの列から数えるのはやめ、指を離したときの止まりの待ちも捨てる（動き始める前に鳴ると、動き始めの位置で選ぶ）
    start.current = null;
    clearTimeout(stop.current);
    el.scrollTo({ left, behavior: slide ? "smooth" : "instant" });
  }, [on, rootRef]);
  useLayoutEffect(keep, [keep, keys.join()]);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const o = new ResizeObserver(() => keep());
    o.observe(el);
    return () => o.disconnect();
  }, [keep, rootRef]);
  // 止まるのを待つ間に描き直しても、今の値で選ぶ
  const latest = useRef({ on, keys, setOn, keep });
  latest.current = { on, keys, setOn, keep };
  /**
   * 横のスクロールが止まった。指を置いている間は何もしない（指を離したら呼び直す）。
   * 指で払ったときは、指を置いたときの列から 1 列までの隣を選ぶ。選んだ列のままなら、その列に合わせ直す（指を置いている間に列の並びが替わったときも、帯と下のタブをそろえる）。
   * 指を置いたときの列は、指を離した後の 1 回の止まりでだけ使う。
   */
  const stopped = () => {
    if (touching.on) return;
    const el = rootRef.current, now = latest.current;
    const from = start.current;
    start.current = null;
    if (!el || el.clientWidth !== aligned.current?.w) return;
    going.current = null;
    const w = step(el) || 1;
    const fromLeft = from === null ? null : leftOf(el, from);
    const at = from !== null && fromLeft !== null ? now.keys.indexOf(from) + Math.max(-1, Math.min(1, Math.round((el.scrollLeft - fromLeft) / w))) : Math.round(el.scrollLeft / w);
    const key = now.keys[Math.max(0, Math.min(now.keys.length - 1, at))];
    if (key && key !== now.on) {
      aligned.current = { w: el.clientWidth, key };
      now.setOn(key);
    } else now.keep();
  };
  const waitStop = () => {
    clearTimeout(stop.current);
    stop.current = setTimeout(stopped, SLIDE);
  };
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return events.onScroll(e);
    drift.seen(e.currentTarget.scrollLeft);
    waitStop();
  };
  // 指を置いたときの列。前の払いが止まる前（惰性や止まりの待ちの間）なら、前の払いで止まる列にする（続けて 2 回払うと 2 列先に止まる。ホームの OneColumn と同じ）
  const startOf = (el: HTMLElement) => {
    const from = start.current, now = latest.current;
    const fromLeft = leftOf(el, from);
    if (from === null || fromLeft === null || el.clientWidth !== aligned.current?.w) return now.on;
    const at = now.keys.indexOf(from) + drift.ahead((el.scrollLeft - fromLeft) / (step(el) || 1));
    return now.keys[Math.max(0, Math.min(now.keys.length - 1, at))] ?? now.on;
  };
  useEffect(() => () => clearTimeout(stop.current), []);
  return (
    <div
      className={`${styles.cols} ${styles.one}`}
      ref={rootRef}
      id="mcols"
      data-testid="member-cols"
      onScrollCapture={onScroll}
      onTouchStartCapture={(e) => {
        if (!touching.on) start.current = startOf(e.currentTarget);
        touching.start(e);
        going.current = null;
        clearTimeout(stop.current);
        events.onTouchStart(e);
      }}
      onTouchMoveCapture={events.onTouchMove}
      onWheelCapture={events.onWheel}
    >
      {children}
    </div>
  );
}

/**
 * 1 列の担当の画面の下のタブ。状態の丸と名前（日記を待つ増やしは回るアイコン）。並びは列と同じで、入らなければ横にスクロールする。右端の「＋」はタブと一緒に送る。
 * 列を並べる幅では出さない。
 */
export function MemberTabs({ list, repo, memberOn, setMemberOn, onAdd }: { list: PersonaList | undefined; repo: string; memberOn: string | null; setMemberOn: (id: string) => void; onAdd?: () => void }) {
  const { layout } = useShell();
  const personas = list?.personas ?? [];
  const { rows, on } = useRows(personas, list?.daemon?.splits, repo, memberOn);
  // 選んだタブが替わったら、そのタブが見えるまでタブの並びを横に送る
  const keys = rows.map(rowId).join(" ");
  useLayoutEffect(() => {
    const tab = document.getElementById(`memberTabs-${on}`);
    const bar = tab?.closest<HTMLElement>("[role=tablist]")?.parentElement;
    if (!tab || !bar) return;
    // タブの位置は、横に送る並び（スクローラー）の中で測る
    const at = tab.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
    const left = at - 4, right = at + tab.offsetWidth + 4;
    if (left < bar.scrollLeft) bar.scrollLeft = left;
    else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
  }, [on, keys, layout.wide]);
  if (layout.wide) return null;
  const tabs = rows.map((e) => ({
    key: rowId(e),
    icon: e.wait ? <Spin className={styles.spin} /> : <StateDot state={e.p.state} />,
    label: e.wait ? (
      <span>{e.wait.name}</span>
    ) : (
      <span>
        {roleLabel(e.p)}
        <span className={styles.vhide}>{`（${STATE_LABEL[e.p.state] ?? e.p.state}）`}</span>
      </span>
    ),
  }));
  return (
    <TabBar
      label="担当"
      tabs={tabs}
      selected={on ?? ""}
      onSelect={setMemberOn}
      id="memberTabs"
      controls="mcols"
      after={
        <AriaButton className={styles.tabadd} id="memberAdd" aria-label="担当を増やす" aria-haspopup="dialog" isDisabled={!personas.some((p) => p.repo === repo && !p.role)} onPress={onAdd}>
          <PlusIcon />
        </AriaButton>
      }
    />
  );
}
