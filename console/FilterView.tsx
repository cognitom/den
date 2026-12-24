// フィルターの画面（設定のメニューの「コマンドフィルター」「ログフィルター」。history.ts の設定の画面の層の custom・std・log）。表示している画面の本文の代わりに出す。
// - カスタムフィルター（custom）: `~/.config/den/filter.md` を、行番号付きの入力欄で書き換える。行番号と外れた行の色は、入力欄の後ろに同じ字・同じ幅で並べた層に出す（折り返しも同じに揃う）。
//   下の保存の段の上に作り直しの様子、左端に標準フィルターへのリンク、右に「元に戻す」「保存」。つながらないときの帯は、保存の段の高さの上に浮かべる。
// - 標準フィルター（std）: den に付いてくる例の一覧を、読むだけの一覧にする。`##` の節は小見出し、フィルターは `:id` ごとに 1 行、オーバーライドは親の行の下に字下げした行。スイッチは command.switch に書く。
// - ログフィルター（log）: ツールとスキルの記録を出すかを 1 行ずつ切り替える。Bash の行は押すとカスタムフィルターの画面に移る。
// 開き方と戻り方（履歴の積み方）: メニューから開くと積み、標準フィルターはカスタムフィルターの上に、ログフィルターの Bash の行からはカスタムフィルターをその上に積む。
// 「‹」は積んだ下に戻り、ログフィルターとメニューから開いたカスタムフィルターの「‹」は画面を閉じる。
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { boardStyles } from "./Board.tsx";
import { Button } from "./Button.tsx";
import { type FilterData, useFilterData } from "./filter-data.ts";
import {
  type BarMessage,
  type CustomFilter,
  type FilterPage,
  type LogTool,
  type Piece,
  type StdLine,
  type StdRow,
  badLines,
  barMessage,
  canSave,
  draftOf,
  exampleOf,
  finder,
  groupFilters,
  groupLogFilter,
  hoursLeft,
  isBuilding,
  isDirty,
  lineStart,
  logList,
  logName,
  logRowState,
  marked,
  stdList,
} from "./filter-model.ts";
import { backFrom, cameBack, stackFilter } from "./filter-nav.ts";
import { movesNow, settingsNow } from "./history.ts";
import { noAutofill } from "./noAutofill.ts";
import { ChevronIcon, ClockIcon, LeftIcon, LockIcon, RightIcon, SearchIcon } from "./icons.tsx";
import { Head } from "./Shell.tsx";
import { Spin } from "./Spin.tsx";
import { SupportButton } from "./Support.tsx";
import { Switch } from "./Switch.tsx";
import { toast } from "./Toast.tsx";
import styles from "./FilterView.module.css";

/** 空の行の高さを保つ字（後ろの層の空の行も、入力欄と同じ 1 行の高さにする）。 */
const ZWSP = "\u200b";

/** 字をキーワードの当たりで分けて、当たった所に印を付ける。 */
function Marked({ pieces }: { pieces: Piece[] }) {
  return <>{pieces.map((p, i) => (p.mark ? <mark key={i} className={styles.mark}>{p.text}</mark> : p.text))}</>;
}

/** 読めなかった知らせ。理由と「読み直す」。 */
function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className={styles.err} role="alert" data-testid="filter-error">
      <span>{text}</span>
      <Button small onPress={onRetry}>
        読み直す
      </Button>
    </div>
  );
}

/** 「‹」。 */
function Back({ id, onPress }: { id: string; onPress: () => void }) {
  return (
    <AriaButton className={styles.back} id={id} aria-label="戻る" onPress={onPress}>
      <LeftIcon />
    </AriaButton>
  );
}

/** キーワードの欄。count は当たった数（キーワードがなければ出さない）。 */
export function Find({ id, countId, value, onChange, count }: { id: string; countId: string; value: string; onChange: (v: string) => void; count: number | null }) {
  return (
    <label className={styles.find} data-testid="filter-find">
      <SearchIcon />
      <input id={id} type="search" enterKeyHint="search" value={value} placeholder="キーワードで探す" aria-label="キーワードで探す" {...noAutofill} autoCapitalize="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      {count !== null ? <span className={styles.count} id={countId}>{count} 件</span> : null}
    </label>
  );
}

/* ---------- カスタムフィルター ---------- */

/** 保存の段の上の文。 */
function Message({ m, onLine }: { m: BarMessage; onLine: (n: number) => void }) {
  switch (m.kind) {
    case "saveErr":
      return <p className={`${styles.msg} ${styles.bad}`} id="lfSaveErr" role="alert">{m.text}</p>;
    case "tomlOnly":
      return <p className={`${styles.msg} ${styles.bad}`} id="lfTomlOnly" role="alert">filter.md がなく filter.toml だけがあるので、ここでは保存できません（作り直す元のフィルター定義がありません）</p>;
    case "saving":
    case "building":
      return (
        <p className={`${styles.msg} ${styles.busy}`} id="lfBusy" role="status">
          <Spin className={styles.spin} />
          {m.kind === "saving" ? "保存しています" : m.text}
        </p>
      );
    case "unbuilt":
      return <p className={`${styles.msg} ${styles.bad}`} id="lfMiss" role="alert">{m.text}</p>;
    case "miss":
      return (
        <div className={`${styles.msg} ${styles.bad}`} id="lfMiss" role="alert">
          <p>検証エラーが {m.failures.length} 件あり、前のフィルターのままです。</p>
          <ul className={styles.miss}>
            {m.failures.map((f, i) => (
              <li key={i}>
                {f.line && m.jump ? (
                  <>
                    <button type="button" className={styles.go} data-lf-line={f.line} onClick={() => onLine(f.line!)}>{f.line} 行</button>
                    {": "}
                  </>
                ) : null}
                {f.text}
              </li>
            ))}
          </ul>
        </div>
      );
    case "stale":
      return <p className={`${styles.msg} ${styles.warn}`} id="lfStale" role="status">filter.md が filter.toml より新しく、まだ作り直していません（作り直しの途中で den が再起動したなど）。保存すると作り直します</p>;
    case "done":
      return <p className={styles.msg} id="lfDone" role="status">作り直しました。新しいフィルターで検出します</p>;
  }
}

/** 保存の段の高さを html の --lfbar-h に入れる（つながらないときの帯を段の上に浮かべる。CSS の --vb-low）。段の文が増えたり幅が変わったりしても追う。 */
function useBarHeight() {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const root = document.documentElement;
    const put = () => root.style.setProperty("--lfbar-h", `${bar.offsetHeight}px`);
    put();
    const size = new ResizeObserver(put);
    size.observe(bar, { box: "border-box" });
    return () => {
      size.disconnect();
      root.style.removeProperty("--lfbar-h");
    };
  }, []);
  return ref;
}

function CustomPage({ f, d, error, draft, setDraft, saveErr, setSaveErr, onBack }: {
  f: FilterData;
  d: CustomFilter | null;
  error: string | null;
  draft: string | null;
  setDraft: (v: string | null) => void;
  saveErr: string;
  setSaveErr: (v: string) => void;
  onBack: () => void;
}) {
  const bar = useBarHeight();
  const ta = useRef<HTMLTextAreaElement | null>(null);
  const lines = useRef<HTMLDivElement | null>(null);
  const text = draftOf(d, draft);
  const bad = badLines(d, draft);
  const saveOk = canSave(d, draft, f.saving);
  const save = () => {
    if (d && canSave(d, draft, f.saving)) f.save(draftOf(d, draft));
  };
  /** 入力欄で行 n（1 から）へ移る。その行を見える所に出し、行の頭に字を打つ位置を置く。 */
  const goLine = (n: number) => {
    const el = ta.current;
    if (!el) return;
    const at = lineStart(el.value, n);
    lines.current?.querySelector(`[data-line="${n}"]`)?.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at);
  };
  /** Ctrl+S（⌘S）で保存する。Caps Lock の間（key が大文字の S）でも。 */
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || !(e.ctrlKey || e.metaKey) || (e.key.toLowerCase() !== "s" && e.code !== "KeyS")) return;
    e.preventDefault();
    save();
  };
  const m = d ? barMessage(d, draft, f.saving, saveErr) : null;
  return (
    <div className={styles.view} id="logFilter" data-testid="filter-custom">
      {/* 右端に「🛟 サポート」（カスタムフィルターのバーだけ。Support.tsx） */}
      <Head title="コマンドフィルター" lead={<Back id="lfBack" onPress={onBack} />} edge testId="filter-head">
        <SupportButton />
      </Head>
      {error ? <Failed text={error} onRetry={f.retryCustom} /> : null}
      {!d ? (
        error ? null : <p className={styles.none}>読み込んでいます…</p>
      ) : (
        <div className={styles.body} id="lfBody" data-testid="filter-editor">
          <div className={styles.ed}>
            <div className={styles.lines} id="lfLines" ref={lines} aria-hidden="true">
              {text.split("\n").map((t, i) => (
                <div key={i} className={styles.line} data-line={i + 1} data-bad={bad.has(i + 1) || undefined}>
                  <span className={styles.n}>{i + 1}</span>
                  <span className={styles.t}>{t || ZWSP}</span>
                </div>
              ))}
            </div>
            <textarea
              ref={ta}
              id="lfText"
              className={styles.ta}
              value={text}
              aria-label="カスタムフィルター（filter.md）"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              wrap="soft"
              onChange={(e) => {
                setDraft(e.target.value);
                setSaveErr("");
              }}
              onKeyDown={onKey}
            />
          </div>
        </div>
      )}
      <div className={styles.bar} id="lfBar" ref={bar} data-testid="filter-bar">
        {m ? <Message m={m} onLine={goLine} /> : null}
        <div className={styles.acts}>
          <Button tone="text" className={styles.link} id="lfStd" onPress={() => stackFilter("std")}>
            標準フィルター
          </Button>
          <Button
            className={styles.act}
            id="lfRevert"
            isDisabled={!isDirty(d, draft) || f.saving}
            onPress={() => {
              setDraft(null);
              setSaveErr("");
            }}
          >
            元に戻す
          </Button>
          <Button tone="fill" className={styles.act} id="lfSave" isDisabled={!saveOk} aria-busy={f.saving || isBuilding(d) || undefined} onPress={save}>
            保存
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ---------- 標準フィルター ---------- */

/** 行を押して開いた内容。バリアントごとの見出しの文、コマンドの例と結果、検出しない例。 */
function OpenRow({ r }: { r: StdRow }) {
  const negs = r.entries.flatMap((e) => e.negatives ?? []);
  return (
    <div className={styles.open} id={`sfOpen-${r.id}`} data-testid="filter-open">
      {r.entries.map((e, i) => (
        <div key={i}>
          <p className={styles.variant}>{e.heading}</p>
          {(e.commands ?? []).map((c, j) => (
            <div key={j}>
              <pre className={styles.cmd}>{c.command}</pre>
              {c.output !== null && c.output !== undefined && c.output !== "" ? <p className={styles.out}>{c.output}</p> : null}
            </div>
          ))}
        </div>
      ))}
      {negs.length ? (
        <>
          <p className={styles.negHead}>マッチしない例</p>
          {negs.map((n, i) => (
            <div key={i}>
              <p className={styles.neg}>{n.reason}</p>
              {(n.commands ?? []).map((c, j) => (
                <pre key={j} className={styles.cmd}>{c.command}</pre>
              ))}
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

/** 1 行。左に開くアイコン、見出しの文と :id（バリアントが 2 つ以上なら「・バリアント n 通り」）、右に ON/OFF のスイッチ。OFF の行（親が OFF のオーバーライドも）は薄く出す。 */
function StdRowView({ l, off, re, opened, onOpen, f, offError }: { l: StdLine; off: Set<string>; re: RegExp | null; opened: boolean; onOpen: () => void; f: FilterData; offError: boolean }) {
  const { row: r, hit, parentOff, near } = l;
  const offSelf = off.has(r.id);
  const n = r.entries.length;
  const busy = !!f.stdBusy;
  return (
    <>
      <div className={styles.row} data-sf-key={r.key} data-ext={r.parent ? "" : undefined} data-off={offSelf || parentOff || undefined} data-near={near || undefined} data-testid="filter-row">
        <AriaButton className={styles.hit} data-sf-row={r.key} aria-expanded={opened} onPress={onOpen}>
          <span className={styles.cv} aria-hidden="true">{opened ? <ChevronIcon /> : <RightIcon />}</span>
          <span className={styles.tx}>
            <span className={styles.title}><Marked pieces={marked(r.title, re)} /></span>
            <span className={styles.id}>
              <Marked pieces={marked(`:${r.id}`, re)} />
              {n > 1 ? <span className={styles.n2}>・バリアント {n} 通り</span> : null}
            </span>
            {hit.heading ? <span className={styles.sn}><Marked pieces={marked(hit.heading, re)} /></span> : null}
            {hit.line ? <span className={styles.sn}><Marked pieces={marked(hit.line, re)} /></span> : null}
          </span>
        </AriaButton>
        <Switch
          className={busy ? styles.held : undefined}
          aria-label={`${r.title}（:${r.id}）`}
          isSelected={!offSelf}
          isDisabled={offError}
          isReadOnly={busy}
          data-sf-switch={r.id}
          onChange={() => f.toggleStd(r.id, !offSelf)}
        />
      </div>
      {opened ? <OpenRow r={r} /> : null}
    </>
  );
}

function StdPage({ f, query, setQuery, openKey, setOpenKey, onBack }: { f: FilterData; query: string; setQuery: (v: string) => void; openKey: string | null; setOpenKey: (v: string | null) => void; onBack: () => void }) {
  const d = f.std.data;
  const re = finder(query);
  const groupsAt = useRef<{ entries: unknown; sections: ReturnType<typeof groupFilters> } | null>(null);
  if (d && groupsAt.current?.entries !== d.entries) groupsAt.current = { entries: d.entries, sections: groupFilters(d.entries) };
  const list = d ? stdList(groupsAt.current!.sections, d.off, re) : null;
  const off = new Set(d?.off ?? []);
  return (
    <div className={styles.view} id="stdFilter" data-testid="filter-std">
      <Head title="標準フィルター" lead={<Back id="sfBack" onPress={onBack} />} edge testId="filter-head" />
      <div className={styles.list} id="sfBody" data-testid="filter-list">
        <Find id="sfQuery" countId="sfCount" value={query} onChange={(v) => { setQuery(v); setOpenKey(null); }} count={list && re ? list.count : null} />
        {f.std.error ? <Failed text={f.std.error} onRetry={f.retryStd} /> : null}
        {d?.offError ? <p className={styles.offErr} id="sfOffErr" role="alert">command.switch を読めないので、どれが OFF か分からず、切り替えられません（{d.offError}）</p> : null}
        {!list ? (
          f.std.error ? null : <p className={styles.none}>読み込んでいます…</p>
        ) : list.sections.length ? (
          list.sections.map((s, si) => (
            <section key={si} aria-label={s.name}>
              <h2 className={styles.sec}>{s.name}</h2>
              <div className={boardStyles.group} data-testid="filter-card">
                {s.lines.map((l) => (
                  <StdRowView key={`${l.row.key}${l.near ? "~" : ""}`} l={l} off={off} re={re} opened={openKey === l.row.key} onOpen={() => setOpenKey(openKey === l.row.key ? null : l.row.key)} f={f} offError={!!d!.offError} />
                ))}
              </div>
            </section>
          ))
        ) : (
          <p className={styles.none}>当たるフィルターはありません</p>
        )}
        {/* 一覧を読めるまでは出さない（一覧が届くと、一番下へ飛ぶので）。ログフィルターも同じ */}
        {list ? (
          <p className={styles.note} id="sfRo">
            <LockIcon />
            den に入っているルール。書き換えはできず、:id ごとに ON・OFF だけ
          </p>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- ログフィルター ---------- */

/**
 * 1 行。1 行目に名前（等幅）、2 行目に記録の文の例（名前しか出ないツールは省く）、右端にスイッチ。OFF の行は名前と例を薄く出す。
 * 既定と違う行は、2 行目の後ろに「既定に戻す」（OFF の行でも薄くしない）。Bash はスイッチの代わりに「›」で、押すとカスタムフィルターの画面に移る。SendMessage は ON のまま押せないスイッチ。
 */
function LogRowView({ r, re, f }: { r: LogTool; re: RegExp | null; f: FilterData }) {
  const name = logName(r);
  if (r.name === "Bash") {
    return (
      <AriaButton className={`${styles.row} ${styles.logRow} ${styles.cmdRow}`} data-lg-cmd="" data-lg-name={r.name} onPress={() => stackFilter("custom")}>
        <span className={styles.ltx}>
          <span className={styles.lname}><Marked pieces={marked(name, re)} /></span>
          <span className={styles.lline}><span className={styles.lex}><Marked pieces={marked(exampleOf(r), re)} /></span></span>
        </span>
        <span className={styles.lgo} aria-hidden="true"><RightIcon /></span>
      </AriaButton>
    );
  }
  const { fixed, on, custom } = logRowState(r);
  const example = exampleOf(r);
  const busy = !!f.logBusy;
  return (
    <div className={`${styles.row} ${styles.logRow}`} data-lg-name={r.name} data-off={on ? undefined : ""} data-testid="filter-log-row">
      <span className={styles.ltx}>
        <span className={styles.lname}><Marked pieces={marked(name, re)} /></span>
        {example || custom ? (
          <span className={styles.lline}>
            {example ? <span className={styles.lex}><Marked pieces={marked(example, re)} /></span> : null}
            {example && custom ? <span className={styles.ldot} aria-hidden="true">·</span> : null}
            {custom ? (
              <AriaButton className={styles.reset} data-lg-reset={r.name} isDisabled={busy} aria-label={`${name} を既定に戻す`} onPress={() => f.setLog(r.name, "default")}>
                既定に戻す
              </AriaButton>
            ) : null}
          </span>
        ) : null}
      </span>
      <Switch
        className={fixed ? styles.fixed : busy ? styles.held : undefined}
        aria-label={name}
        isSelected={on}
        isDisabled={fixed}
        isReadOnly={busy}
        data-lg-switch={fixed ? undefined : r.name}
        onChange={() => f.setLog(r.name, r.shown ? "off" : "on")}
      />
    </div>
  );
}

function LogPage({ f, query, setQuery, onBack, onScroll, listRef }: { f: FilterData; query: string; setQuery: (v: string) => void; onBack: () => void; onScroll: (top: number) => void; listRef: (el: HTMLDivElement | null) => void }) {
  const d = f.log.data;
  const re = finder(query);
  const groupsAt = useRef<{ tools: unknown; sections: ReturnType<typeof groupLogFilter> } | null>(null);
  if (d && groupsAt.current?.tools !== d.tools) groupsAt.current = { tools: d.tools, sections: groupLogFilter(d.tools) };
  const list = d ? logList(groupsAt.current!.sections, re) : null;
  const n = d?.learning ? hoursLeft(d.learnedAt) : null;
  return (
    <div className={styles.view} id="lgFilter" data-testid="filter-log">
      <Head title="ログフィルター" lead={<Back id="lgBack" onPress={onBack} />} edge testId="filter-head" />
      <div className={styles.list} id="lgBody" data-testid="filter-list" ref={listRef} onScroll={(e) => onScroll(e.currentTarget.scrollTop)}>
        <Find id="lgQuery" countId="lgCount" value={query} onChange={setQuery} count={list && re ? list.count : null} />
        {d?.learning ? (
          <p className={styles.learn} id="lgLearn" role="status">
            <ClockIcon />
            <span>ツールとスキルの学習中…{n === null ? "" : `（あと ${n} 時間）`}</span>
          </p>
        ) : null}
        {f.log.error ? <Failed text={f.log.error} onRetry={f.retryLog} /> : null}
        {!list ? (
          f.log.error ? null : <p className={styles.none}>読み込んでいます…</p>
        ) : list.sections.length ? (
          list.sections.map((s) => (
            <section key={s.name} aria-label={s.name}>
              <h2 className={styles.sec}>{s.name}</h2>
              <div className={boardStyles.group} data-testid="filter-card">
                {s.groups.map((g, gi) => (
                  <div key={gi} className={styles.group}>
                    {g.name !== null ? <h3 className={styles.sub}><Marked pieces={marked(g.name, re)} /></h3> : null}
                    {g.rows.map((r) => (
                      <LogRowView key={r.name} r={r} re={re} f={f} />
                    ))}
                  </div>
                ))}
              </div>
            </section>
          ))
        ) : (
          <p className={styles.none}>{re ? "当たるツール・スキルはありません" : "まだツール・スキルを使っていません"}</p>
        )}
        {list ? <p className={styles.note} id="lgRo">OFF にしたツール・スキルは、記録に出さない</p> : null}
      </div>
    </div>
  );
}

/* ---------- 画面 ---------- */

/** 画面を開いた回数。預かる鍵に入れ、開くたびに読み直す（前に開いたときの結果は使わない）。 */
let opens = 0;
const ZERO: Record<FilterPage, number> = { custom: 0, std: 0, log: 0 };

/** ページの移り。from は前の画面（開いたときは null）、back はカスタムフィルターからその下のログフィルターに戻ったか、keep は前に読んだ内容を残すか。 */
type Move = { from: FilterPage | null; to: FilterPage; back: boolean; keep: boolean; n: number };

/**
 * 閉じた画面から残した、カスタムフィルターの打ちかけ。カスタムフィルターを出している間に、ほかの設定の画面に置き換わったときと、
 * レールや一覧で移ったときに残し、次に開いたときに続きから書ける。「‹」と戻るで閉じたときは捨てる。
 * base は残したときの保存した内容。開き直して読んだ filter.md がこれと違えば捨てる（新しい filter.md を古い打ちかけで上書きしない）。
 */
let kept: { draft: string; base: string | null } | null = null;

/** フィルターの画面。page は開いている画面（history.ts の設定の画面の settings）。 */
export function FilterView({ page }: { page: FilterPage }) {
  const [open] = useState(() => ++opens);
  const [rounds, setRounds] = useState(ZERO);
  // 前に閉じたときに残した打ちかけ。読むのは初めの描画で、消すのは描いた後（StrictMode で描き直しても失わない）
  const [restored] = useState(() => kept);
  useEffect(() => {
    kept = null;
  }, []);
  // カスタムフィルターの打ちかけ（null なら保存した内容）と、保存を断られた理由。残した打ちかけがあれば、続きから
  const [draft, setDraft] = useState<string | null>(() => restored?.draft ?? null);
  // 残した打ちかけを、読んだ filter.md と比べたか
  const [checked, setChecked] = useState(restored === null);
  const [saveErr, setSaveErr] = useState("");
  const [sfQuery, setSfQuery] = useState("");
  const [sfOpen, setSfOpen] = useState<string | null>(null);
  const [lgQuery, setLgQuery] = useState("");
  // カスタムフィルターを、ログフィルターの Bash の行から、その上に積んで開いたか
  const [overLog, setOverLog] = useState(false);
  const [move, setMove] = useState<Move>({ from: null, to: page, back: false, keep: false, n: 0 });

  // 画面が替わったら、描く前に、移った先で捨てるものを捨てる。
  // カスタムフィルターと標準フィルターの行き来では、読んだ内容と打ちかけを残す。ログフィルターとの間を移ったときは、移った先の前に読んだ内容を捨てて読み直し、
  // 読み終えるまで入力欄を出さない（古い内容に書いて保存し、新しい filter.md を上書きしないように）。ログフィルターから移ったときは、前の打ちかけも捨てる。
  // カスタムフィルターからその下のログフィルターに戻ったときは、探す欄の語と一覧とスクロールを残し、裏で読み直す
  if (move.to !== page) {
    const from = move.to;
    // 戻ったのは、積んだ下の画面に「‹」か戻るで着いたときだけ（メニューで置き換えたときは、開き直す）
    const back = page === "log" && from === "custom" && overLog && cameBack();
    if (page === "log" || (page === "custom" && from !== "std")) setOverLog(page === "custom" && from === "log");
    const fresh = (from === "log") !== (page === "log");
    // ログフィルターへ移ったら、打ちかけを捨てる
    if (page === "log") setDraft(null);
    if (fresh && !back) {
      if (page === "log") {
        setRounds((r) => ({ ...r, log: r.log + 1 }));
        setLgQuery("");
      } else {
        setRounds((r) => ({ ...r, custom: r.custom + 1, std: r.std + 1 }));
        setSaveErr("");
        setSfQuery("");
        setSfOpen(null);
        if (from === "log") setDraft(null);
      }
    }
    setMove({ from, to: page, back, keep: !fresh || back, n: move.n + 1 });
  }

  const pageNow = useRef<FilterPage | null>(page);
  const draftNow = useRef(draft);
  draftNow.current = draft;
  // 閉じたら、カスタムフィルターを出していて、ほかの設定の画面に置き換わったか移った（go）ときだけ打ちかけを残す。「‹」と戻るは、どちらでもない
  const movesAt = useRef(movesNow());
  const shownNow = useRef(page);
  shownNow.current = page;
  const baseNow = useRef<string | null | undefined>(undefined);
  useEffect(
    () => () => {
      const s = settingsNow().settings;
      const keep = shownNow.current === "custom" && draftNow.current !== null && baseNow.current !== undefined && (s === "store" || s === "meeting" || movesNow() !== movesAt.current);
      kept = keep ? { draft: draftNow.current!, base: baseNow.current! } : null;
    },
    [],
  );
  useEffect(() => {
    pageNow.current = page;
    return () => {
      pageNow.current = null;
    };
  }, [page]);
  const f = useFilterData({
    open,
    page,
    rounds,
    onToast: (text) => toast(text),
    pageNow: () => pageNow.current,
    draftNow: () => draftNow.current,
    setDraft,
    setSaveErr,
  });
  baseNow.current = f.custom.data ? f.custom.data.text : undefined;
  // 残した打ちかけは、開き直して読んだ filter.md が残したときと違えば捨てる（入力欄を出す前に）
  if (!checked && f.custom.data) {
    setChecked(true);
    if (f.custom.data.text !== restored?.base) setDraft(null);
  }

  // ログフィルターの一覧のスクロールの位置（カスタムフィルターへ移る前のもの。戻ったら戻す）
  const logTop = useRef(0);
  const logList = useRef<HTMLDivElement | null>(null);
  // 移ったら、残した内容を裏で読み直し、ログフィルターに戻ったらスクロールを戻し、「‹」にフォーカスする
  const { reread } = f;
  useLayoutEffect(() => {
    if (move.keep) reread(move.to);
    if (move.back && logList.current) logList.current.scrollTop = logTop.current;
    document.getElementById(move.to === "custom" ? "lfBack" : move.to === "std" ? "sfBack" : "lgBack")?.focus({ preventScroll: true });
    // 移ったときだけ（move.n が替わったとき）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move.n]);

  const onBack = () => backFrom(page);
  if (page === "custom") {
    return <CustomPage f={f} d={f.custom.data} error={f.custom.error} draft={draft} setDraft={setDraft} saveErr={saveErr} setSaveErr={setSaveErr} onBack={onBack} />;
  }
  if (page === "std") return <StdPage f={f} query={sfQuery} setQuery={setSfQuery} openKey={sfOpen} setOpenKey={setSfOpen} onBack={onBack} />;
  return (
    <LogPage
      f={f}
      query={lgQuery}
      setQuery={setLgQuery}
      onBack={onBack}
      onScroll={(top) => {
        logTop.current = top;
      }}
      listRef={(el) => {
        logList.current = el;
      }}
    />
  );
}

