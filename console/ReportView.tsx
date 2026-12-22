// レポートの画面（/?view=report。リポジトリの画面からは /r/<短縮名>?view=report）。設定の reports/ の速報と日次のまとめと会議の記録を出す。
// - 一覧は日ごとに 1 枚のカード。日次のまとめ（日付、「日次」のバッジ、気にすべき点の数、要約の 1 行目）の下に、会議の記録（「会議」「小さな会議」のバッジと
//   終えた時刻、要約の 1 行目）、速報を範囲だけ小さく並べる。今日の分は「日次のまとめは深夜にできます」と会議の記録と速報だけ。
//   速報を開いて並べるのは今日を含む直近 3 日で、前の日は「速報 n 本 ⌄」とだけ出し、押すと開く（会議の記録は畳まない）。月が替わるところに月の見出し。下へ読み進めたら古い日を読み足す。
//   バーの右の「すべての月 ⌄」で、月を選んで絞り込む。
// - 中身は md を描く。日付と種類はバーに出す（md の一番上の見出しは出さない。会議の記録の種類は、get_report の定期の会議か小さな会議かで決める）。本文は 760px までで左寄せ。
// - 列を並べる幅では、一覧（360px）の右に中身を並べる（何も選んでいなければ一番新しい日次のまとめを出す）。1 列では一覧から中身に移り、バーの「‹」で一覧に戻る。
// 選んだレポートはアドレスに載せる（address.ts の reportOf）。1 列で開いたら履歴に積み（戻ると一覧）、列を並べる幅では積まずに置き換える。
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { reportOf, reportUrl } from "./address.ts";
import { Badge } from "./Badge.tsx";
import { Button as TextButton } from "./Button.tsx";
import { goBack, pushOpen, replace, useEntry } from "./history.ts";
import { CalendarIcon, ChevronIcon, DocIcon, LeftIcon, WarnIcon } from "./icons.tsx";
import { Menu, MenuItem } from "./Menu.tsx";
import {
  type Block,
  type FlashRow,
  type MeetingRecord,
  type ReportDay,
  type ReportPage,
  dayLabel,
  dayRows,
  infoOf,
  inline,
  listItems,
  meetingKind,
  monthLabel,
  parseMd,
  recentDay,
  shownPick,
} from "./report-model.ts";
import { NEAR_END, type Reports, useReportDoc, useReports } from "./report-data.ts";
import { Head, useShell } from "./Shell.tsx";
import styles from "./ReportView.module.css";

/** 気にすべき点の数（右端の警告の三角と数）。0 なら出さない。 */
function Warn({ n }: { n: number | undefined }) {
  if (!Number.isFinite(n) || !n || n <= 0) return null;
  return (
    <span className={styles.warn} role="img" aria-label={`気にすべき点 ${n}`}>
      <WarnIcon />
      <span aria-hidden="true">{n}</span>
    </span>
  );
}

/** 速報の 1 行。カスタムのレポーターの速報は、「速報」の代わりにレポーターの名前と、範囲の代わりに書いた時刻。 */
function FlashLine({ f, cur, onPick }: { f: FlashRow; cur: string | null; onPick: (name: string) => void }) {
  return (
    <li>
      <Button className={styles.flash} data-custom={f.custom || undefined} data-rp-pick={f.name} aria-current={cur === f.name} onPress={() => onPick(f.name)}>
        <span className={styles.fk}>{f.kind}</span>
        <span className={styles.fr}>{f.when}</span>
        <Warn n={f.concerns} />
      </Button>
    </li>
  );
}

/** 会議の記録の 1 行。「会議」か「小さな会議」のバッジと終えた時刻、要約の 1 行目。 */
function MeetingLine({ m, cur, onPick }: { m: MeetingRecord; cur: string | null; onPick: (name: string) => void }) {
  return (
    <li>
      <Button className={styles.meeting} data-rp-pick={m.name} aria-current={cur === m.name} onPress={() => onPick(m.name)}>
        <span className={styles.dl}>
          <Badge tone="kind">{meetingKind(m)}</Badge>
          <span className={styles.fr}>{m.at ?? ""}</span>
        </span>
        {m.summary ? <span className={styles.sum}>{m.summary}</span> : null}
      </Button>
    </li>
  );
}

/** 1 日のカード。日次のまとめの行（なければ日付と添え書き）と、会議の記録と、速報。会議の記録は、前の日でも畳まずに並べる。 */
function DayCard({ d, list, cur, opened, onOpen, onPick }: { d: ReportDay; list: ReportPage; cur: string | null; opened: boolean; onOpen: () => void; onPick: (name: string) => void }) {
  const today = d.day === list.today;
  const label = dayLabel(d.day, list.today);
  const head = d.daily ? (
    <Button className={styles.daily} data-rp-pick={d.daily.name} aria-current={cur === d.daily.name} onPress={() => onPick(d.daily!.name)}>
      <span className={styles.dl}>
        <span className={styles.date}>{label}</span>
        <Badge tone="kind">日次</Badge>
        <Warn n={d.daily.concerns} />
      </span>
      {d.daily.summary ? <span className={styles.sum}>{d.daily.summary}</span> : null}
    </Button>
  ) : (
    <div className={styles.daily} data-static>
      <span className={styles.dl}>
        <span className={styles.date}>{label}</span>
      </span>
      {today ? <span className={styles.sum}>日次のまとめは深夜にできます</span> : null}
    </div>
  );
  const rows = dayRows(d);
  const flashes = !rows.length ? null : recentDay(d.day, list.today) || opened ? (
    <ul className={styles.flashes}>
      {rows.map((f) => (
        <FlashLine key={f.name} f={f} cur={cur} onPick={onPick} />
      ))}
    </ul>
  ) : (
    <Button className={styles.more} aria-expanded={false} onPress={onOpen}>
      速報 {rows.length} 本
      <ChevronIcon />
    </Button>
  );
  const meetings = d.meetings.length ? (
    <ul className={styles.meetings}>
      {d.meetings.map((m) => (
        <MeetingLine key={m.name} m={m} cur={cur} onPick={onPick} />
      ))}
    </ul>
  ) : null;
  return (
    <section className={styles.day} aria-label={label} data-testid="report-day">
      {head}
      {meetings}
      {flashes}
    </section>
  );
}

/** 読めなかった知らせ。理由と「読み直す」。 */
function Failed({ text, onRetry, className }: { text: string; onRetry: () => void; className?: string }) {
  return (
    <div className={className ? `${styles.err} ${className}` : styles.err} role="alert">
      <span>{text}</span>
      <TextButton small onPress={onRetry}>
        読み直す
      </TextButton>
    </div>
  );
}

/** 一覧の中身。月が替わるところに月の見出し（すべての月を出しているときだけ）。 */
function ListBody({ r, cur, onPick }: { r: Reports; cur: string | null; onPick: (name: string) => void }) {
  const list = r.list;
  if (!list) return r.listError ? <Failed text={r.listError} onRetry={r.retry} /> : <p className={styles.none}>読み込んでいます…</p>;
  if (!list.days.length)
    return <p className={styles.none} data-testid="report-empty">{r.month ? `${monthLabel(r.month, null)}のレポートはありません` : "まだレポートはありません。den が人格の動きを速報にまとめると、ここに並びます"}</p>;
  return (
    <>
      {listItems(list, r.month !== null).map((i) =>
        "month" in i ? (
          <h2 key={i.key} className={styles.month}>
            {monthLabel(i.month, list.today)}
          </h2>
        ) : (
          <DayCard key={i.key} d={i.day} list={list} cur={cur} opened={r.opened.has(i.day.day)} onPick={onPick} onOpen={() => r.openDay(i.day.day)} />
        ),
      )}
      {r.older ? (
        <p className={`${styles.none} ${styles.older}`} role="status">
          読み込んでいます…
        </p>
      ) : r.olderFailed ? (
        <Failed className={styles.older} text="前の日を読み込めませんでした" onRetry={() => r.loadOlder(true)} />
      ) : null}
    </>
  );
}

/** 「すべての月」の項目の鍵（月は YYYY-MM なので重ならない）。 */
const ALL = "all";

/** バーの右の月の絞り込み。カレンダーのアイコンと今の選択と「⌄」。メニューは「すべての月」と、md のある月。 */
function MonthPick({ r }: { r: Reports }) {
  const label = r.month ? monthLabel(r.month, null) : "すべての月";
  const months = r.months;
  return (
    <Menu
      label="月"
      surface="month"
      selectionMode="single"
      selectedKeys={[r.month ?? ALL]}
      disallowEmptySelection
      onAction={(key) => r.chooseMonth(key === ALL ? null : String(key))}
      trigger={
        <Button className={styles.pick} id="rpMonthBtn" aria-label={`月で絞り込む（${label}）`}>
          <CalendarIcon />
          <span>{label}</span>
          <ChevronIcon />
        </Button>
      }
    >
      <MenuItem id={ALL}>すべての月</MenuItem>
      {months.map((m) => (
        <MenuItem key={m} id={m}>
          {monthLabel(m, null)}
        </MenuItem>
      ))}
    </Menu>
  );
}

/** 中身の見出し。書類のアイコンと日付、種類のバッジ（速報は範囲も）。small は読んだ会議の記録が小さな会議か（会議の記録でないか、まだ読んでいなければ null）。 */
function docTitle(list: ReportPage | null, name: string | null, small: boolean | null): ReactNode {
  const info = name ? infoOf(list, name, small) : null;
  return (
    <span className={styles.dt}>
      <span className={styles.ic} aria-hidden="true">
        <DocIcon />
      </span>
      <span>{info ? dayLabel(info.day, list?.today ?? null) : ""}</span>
      {info ? <Badge tone="kind">{info.kind}</Badge> : null}
      {info?.when ? <span className={styles.range}>{info.when}</span> : null}
    </span>
  );
}

/** md の行の中。 */
function Inline({ text }: { text: string }) {
  return (
    <>
      {inline(text).map((s, i) => (s.kind === "code" ? <code key={i}>{s.text}</code> : s.kind === "b" ? <b key={i}>{s.text}</b> : s.text))}
    </>
  );
}

/** md の段。 */
function MdBlock({ b }: { b: Block }) {
  switch (b.kind) {
    case "h2":
      return <h2><Inline text={b.text} /></h2>;
    case "h3":
      return <h3><Inline text={b.text} /></h3>;
    case "quote":
      return <blockquote><Inline text={b.text} /></blockquote>;
    case "pre":
      return <pre><code>{b.text}</code></pre>;
    case "p":
      return <p><Inline text={b.text} /></p>;
    default: {
      const L = b.kind;
      return (
        <L>
          {b.items.map((it, i) => (
            <li key={i} data-deep={it.deep || undefined}>
              <Inline text={it.text} />
            </li>
          ))}
        </L>
      );
    }
  }
}

/** 中身の本文。 */
function DocBody({ doc, name, waiting }: { doc: ReturnType<typeof useReportDoc>; name: string | null; waiting: boolean }) {
  // 名前がなくても、一覧を読んでいる間（列を並べる幅で、最初に出す日次のまとめがまだ決まらない）は「読み込んでいます…」
  const body = !name && waiting ? (
    <p className={styles.none} role="status">読み込んでいます…</p>
  ) : !name ? (
    <p className={styles.none}>左の一覧からレポートを選んでください</p>
  ) : doc.error ? (
    <Failed text={doc.error} onRetry={doc.retry} />
  ) : doc.text === null ? (
    <p className={styles.none} role="status">読み込んでいます…</p>
  ) : (
    <article className={styles.md}>
      {parseMd(doc.text).map((b, i) => (
        <MdBlock key={i} b={b} />
      ))}
    </article>
  );
  return (
    <div className={styles.doc} id="rpDoc" tabIndex={-1} data-testid="report-doc">
      {body}
    </div>
  );
}

/** レポートの画面。repo は表示しているリポジトリ（ホームから開いたなら null）。 */
export function ReportView({ repo }: { repo: string | null }) {
  const one = !useShell().layout.wide;
  const entry = useEntry();
  const pick = reportOf(new URL(entry.href, location.origin).search);
  const r = useReports();
  const cur = shownPick(r.list, pick, one);
  // 中身は、見出しのバッジ（小さな会議か）にも使うので、ここで読む（1 列で一覧を見せている間は cur が null で、読まない）
  const doc = useReportDoc(r.open, cur);
  const listEl = useRef<HTMLDivElement | null>(null);
  // 1 列で中身に移る前の、一覧のスクロールの位置と開いていた行。一覧に戻ったら戻す
  const kept = useRef<{ top: number; name: string } | null>(null);

  /** 一覧のレポートを選ぶ。1 列では中身に移って履歴に積み、列を並べる幅では積まずに置き換える。 */
  const onPick = (name: string) => {
    if (one) {
      if (pick !== null) return;
      kept.current = { top: listEl.current?.scrollTop ?? 0, name };
      pushOpen(reportUrl(repo, name));
    } else if (name !== pick) replace(reportUrl(repo, name));
  };
  /** 1 列で中身から一覧に戻る。開いて積んだ項目にいれば戻るで外し、アドレスで開いたならアドレスだけを置き換える。 */
  const back = () => {
    if (entry.back) goBack(1);
    else replace(reportUrl(repo, null), true);
  };

  const showList = !one || pick === null;
  // 1 列で中身に移ったら「‹」にフォーカスする。一覧に戻ったら、読んでいた位置に戻してから、開いていた行にフォーカスする
  useLayoutEffect(() => {
    // 列を並べる幅に広げたら、戻す位置は捨てる（一覧は外さないので、そのまま見せる）
    if (!one) {
      kept.current = null;
      return;
    }
    if (pick !== null) {
      document.getElementById("reportBack")?.focus({ preventScroll: true });
      return;
    }
    const was = kept.current;
    if (!was || !listEl.current) return;
    kept.current = null;
    listEl.current.scrollTop = was.top;
    listEl.current.querySelector<HTMLElement>(`[data-rp-pick="${CSS.escape(was.name)}"]`)?.focus({ preventScroll: true });
  }, [one, pick]);

  // 一覧が枠を埋めないか、下端の近くまで読み進めていたら、古い日を読み足す（読み足せなかった後は、「読み直す」を押すまで読み足さない）
  const fill = () => {
    const el = listEl.current;
    // 1 列で中身を見せている間（一覧を隠している）は読み足さない
    if (el && el.clientHeight > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) r.loadOlder();
  };
  useEffect(fill);
  // 月を選び直したら、一覧の一番上から見せる
  const monthWas = useRef(r.month);
  useLayoutEffect(() => {
    if (monthWas.current === r.month) return;
    monthWas.current = r.month;
    if (listEl.current) listEl.current.scrollTop = 0;
  }, [r.month]);
  const onScroll = (_e: UIEvent<HTMLDivElement>) => fill();

  const listHead = (
    <Head title="レポート" tight column={one ? undefined : "list"} testId="report-head">
      <MonthPick r={r} />
    </Head>
  );
  const list = (
    <div ref={listEl} className={styles.list} id="rpList" data-testid="report-list" onScroll={onScroll}>
      <ListBody r={r} cur={cur} onPick={onPick} />
    </div>
  );
  // 一覧は、1 列で中身を見せている間も外さずに隠し、幅を替えても同じ所に置く（開いた日と、読み足した分を保つ）
  const lead = one ? (
    <Button className={styles.back} id="reportBack" aria-label="一覧に戻る" onPress={back}>
      <LeftIcon />
    </Button>
  ) : undefined;
  return (
    <div className={one ? styles.one : styles.wide} id="report">
      <section className={styles.listCol} aria-label="レポートの一覧" hidden={!showList}>
        {listHead}
        {list}
      </section>
      {one && showList ? null : (
        <section className={styles.docCol} aria-label="レポートの中身">
          <Head title={docTitle(r.list, cur, doc.small)} lead={lead} noMenu={!one} plain={!one} testId="report-doc-head" />
          <DocBody doc={doc} name={cur} waiting={!one && r.list === null && r.listError === null} />
        </section>
      )}
    </div>
  );
}
