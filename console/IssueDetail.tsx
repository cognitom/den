// リポジトリのイシューの画面の、選んだ issue か PR の列。
// - イシューの列: ヘッダーに状態のアイコンと番号と、右端にまとまりごとのボタンかマージ権のスイッチ。その下に、タイトル（右端に GitHub へのリンク）、オーナー、
//   PR のリスト（閉じた PR も。押すと、その PR を PR の列に出す）、本文（全部）、PR の列に出さない回のレビューの指摘。
// - PR の列: リストで選んだ PR（選んでいなければ最後に更新した PR）。タイトル、作成した担当とブランチ、変化量、本文（画面の高さの 1/3 で切り、「続きを表示」で開閉）、その PR のレビューの指摘。
//   一覧で PR を選んだときは、イシューの列を出さずに PR の列だけを出し、ヘッダーに「停止」か「キュー」とマージ権のスイッチ、タイトルの下にオーナーを置く。
// - ログの列: ヘッダーに記録を集めた条件（引いた番号、閉じる PR の番号、ブランチ名）のピル。中身はホームの issue の列と同じ並び（IssueColumn.tsx の IssueLogFeed）。
// イシューの列と PR の列は、カードを下に引くと本文を読み直す（PullReload.tsx。イシューの列はログも）。ログの列は引かない。
// 中身の決め方は issue-model.ts、読むものは issue-data.ts。指摘の行と記録の行は、ホームの issue の列の部品（IssueColumn.tsx）を使う。
import { type ReactNode, type UIEvent, useEffect, useMemo, useRef } from "react";
import { Button } from "react-aria-components";
import { Button as PillButton } from "./Button.tsx";
import { Box } from "./Card.tsx";
import type { DiffSize, Persona, PersonaList, Work, ClosedItem } from "./den.ts";
import { people } from "./home-model.ts";
import { AllGreenMark, ExtIcon, PlayIcon, RadarIcon, RightIcon, ShieldIcon, StopIcon, TalkIcon, UndoIcon, WarnIcon } from "./icons.tsx";
import { ClippedBody, BodyMarkdown } from "./IssueBody.tsx";
import { IssueLogFeed, IssueMark, OwnerRow, RoundCard } from "./IssueColumn.tsx";
import { type FindingsOf, LOG_NEAR, useFindings, useIssueBody, useIssueLog } from "./issue-data.ts";
import { type Contents, type Part, type RoundList, type Shown, contentsOf, findingsIssues, issueRounds, itemOf, logNumber, pullPart, pullRounds, pullStamp } from "./issue-model.ts";
import { MergeSwitch, httpUrl } from "./IssueList.tsx";
import { Head, rel } from "./Shell.tsx";
import { HomeContext, type HomeCtx, useHome } from "./Timeline.tsx";
import { mergeOn } from "./home-model.ts";
import type { IssueActs } from "./work-data.ts";
import { closedPulls, ownerOf } from "./work.ts";
import { PullReload } from "./PullReload.tsx";
import { Spin } from "./Spin.tsx";
import { useRecord } from "./Record.tsx";
import colStyles from "./IssueColumn.module.css";
import styles from "./IssueDetail.module.css";

/* ---------- 読むもの ---------- */

/**
 * 番号 n の列に要るもの（中身、本文、ログ、指摘）。pick は PR の列に出す PR の番号。一覧がまだ届いていないか、n が null なら中身は null。
 * どの一覧にもない番号は、ログか本文を読めるまで状態が分からない（中身の known）。
 */
export function useDetail(repo: string | null, work: Work | null, n: number | null, pick: number | null, closed: ClosedItem[] | null, list: PersonaList | undefined) {
  const at = work && n !== null ? n : null;
  const log = useIssueLog(repo, work && at !== null ? logNumber(work, at) : null);
  const listed = work && at !== null ? itemOf(work, at) : null;
  const listedPull = !!work && !!listed && !listed.outside && (work.pulls.includes(listed) || closedPulls(work).includes(listed));
  const rereadOf = (number: number) => work?.rereads?.[String(number)] ?? null;
  const body = useIssueBody(repo, listed ? { number: listed.number, url: listed.url, seen: listed.updated_at ?? null, pull: listedPull, reread: rereadOf(listed.number) } : null);
  const c = useMemo(
    () => (work && at !== null ? contentsOf(work, at, pick, { closed, log: log.data?.item ?? null, body: body.data?.issue ?? null }) : null),
    [work, at, pick, closed, log.data?.item, body.data?.issue],
  );
  // PR の列の項目。一覧にあればそれ（ブランチ、変化量、作成した担当）、なければ番号から引いた項目（タイトルは本文から）
  const pr = c?.shown ?? null;
  const item = c && pr && work ? (c.pull ? c.listed : itemOf(work, pr.number)) : null;
  // 一覧にない PR（閉じた issue の pulls だけで見つかるもの）は、itemOf の URL が /issues/n なので、PR の URL を先に使う（本文の相対リンクの基になる）
  const pullUrl = item?.outside ? (pr?.url ?? item.url) : (item?.url ?? pr?.url);
  const pullBody = useIssueBody(repo, pr && item ? { number: pr.number, url: pullUrl ?? null, seen: item.updated_at ?? null, pull: true, reread: rereadOf(pr.number) } : null);
  const full: Shown | null = c && pr ? (c.pull ? c.it : item && !item.outside ? item : pr) : null;
  const findings = useFindings(repo, c && work ? findingsIssues(c, work.repo_full) : [], list?.daemon);
  return { c, log, body, pullBody, full, findings, repoFull: work?.repo_full ?? null };
}
export type Detail = ReturnType<typeof useDetail>;

/* ---------- 部品 ---------- */

/** 記録の行と指摘の行が使うもの（ホームの issue の列の部品は HomeContext から読む）。ログの行を押すと、記録の詳細を開く（Record.tsx）。 */
export function DetailContext({ personas, merge, children }: { personas: Persona[] | null; merge: HomeCtx["merge"]; children: ReactNode }) {
  const who = useMemo(() => people(personas ?? []), [personas]);
  const { sending, step } = merge;
  const record = useRecord();
  const ctx: HomeCtx = useMemo(
    () => ({ who, onOpen: record.open, picked: record.at, ask: { busy: null, linked: false, answer: () => {}, dismiss: () => {}, chat: () => {} }, merge: { sending, step } }),
    [who, record.open, record.at, sending, step],
  );
  return <HomeContext.Provider value={ctx}>{children}</HomeContext.Provider>;
}

/** タイトルの段。右端に GitHub へのリンク。 */
function TitleRow({ title, url, n }: { title: string; url: string | null; n: number }) {
  if (!title && !url) return null;
  return (
    <div className={styles.title}>
      {title ? <h2 className={styles.htitle}>{title}</h2> : <span />}
      {url ? (
        <a className={styles.ext} href={url} target="_blank" rel="noopener" aria-label={`#${n} を GitHub で開く`}>
          <ExtIcon />
        </a>
      ) : null}
    </div>
  );
}

/** 受け持ちの人格の行の文。「オーナー 🛒 shop/調査担当」。人格の一覧で引けなければ、渡された名前。 */
function OwnerLine({ owner, personas, className = styles.owner }: { owner: { id: string; name?: string | null } | null | undefined; personas: Persona[]; className?: string }) {
  const w = people(personas).who(owner?.id) ?? { emoji: "💻", name: owner?.name ?? "" };
  return <div className={className} data-testid="owner">{`オーナー ${w.emoji} ${w.name}`}</div>;
}

/** PR の状態の読み上げ（open の PR には付けない）。 */
const STATE_WORD: Record<string, string> = { merged: "マージ", closed: "閉じた" };

/**
 * PR のリストの 1 行。状態のアイコン、番号、最後に更新した時刻、右向きの矢印。押すと、その PR を PR の列に出す（1 列では PR の列に移る）。
 * 選んでいる行は地の色と太字（aria-current）。
 */
function PullPick({ pr, part, on, onPick }: { pr: Shown; part: Part; on: boolean; onPick: (n: number) => void }) {
  const at = pullStamp(pr);
  const word = STATE_WORD[pr.state ?? ""];
  return (
    <Button className={styles.pick} data-pull-pick={pr.number} aria-current={on || undefined} onPress={() => onPick(pr.number)}>
      <IssueMark i={pullPart(part, pr)} />
      <span className={styles.rpno}>
        {`PR #${pr.number}`}
        {pr.all_green === true ? <AllGreenMark /> : null}
        {word ? <span className={styles.vhide}>{`（${word}）`}</span> : null}
      </span>
      {at === null ? null : <span className={`${colStyles.htm} ${styles.ptm}`}>{rel(at)}</span>}
      <RightIcon />
    </Button>
  );
}

/** レビューの指摘の並び。回がなく、読めなかったのでもなければ出さない。 */
function Reviews({ list, part }: { list: RoundList; part: Part }) {
  if (!list.rounds.length && !list.failed) return null;
  return (
    <ul className={styles.reviews} aria-label="レビューの指摘" data-testid="reviews">
      {list.failed ? <li className={styles.fail}>指摘を読み込めませんでした</li> : null}
      {list.rounds.map((x) => (
        <RoundCard key={x.key} r={x.r} i={part} timed />
      ))}
    </ul>
  );
}

/** 作成した担当（open な PR の created_by）とブランチの 1 行。「🛒 shop/在庫 · fix/53 → release/winter-sale」。どちらもなければ出さない。 */
function PullMeta({ pr, personas }: { pr: Shown; personas: Persona[] }) {
  const p = pr.created_by ? people(personas).who(pr.created_by.id) : null;
  const name = p?.name || pr.created_by?.name || "";
  const by = name ? `${p?.emoji ?? "💻"} ${name}` : "";
  const head = typeof pr.branch === "string" ? pr.branch : "";
  const branch = [head, pr.non_default_base ? `→ ${pr.non_default_base}` : ""].filter(Boolean).join(" ");
  const parts = [by, branch].filter(Boolean);
  return parts.length ? <div className={styles.owner} data-testid="pull-meta">{parts.join(" · ")}</div> : null;
}

/** 変化量の内訳。拡張子ごとの内訳と、対象外フォルダの下の行数。どちらもなければ出さない。 */
type DiffDetail = DiffSize & { kinds?: { name: string; added: number; removed: number }[]; excluded?: { added: number; removed: number } };
const count = (n: number) => Number(n).toLocaleString("en-US");
const Lines = ({ d }: { d: { added: number; removed: number } }) => (
  <>
    <span className={styles.dfa}>{`+${count(d.added)}`}</span>
    <span className={styles.dfr}>{`−${count(d.removed)}`}</span>
  </>
);
function Diff({ pr }: { pr: Shown }) {
  const d = (pr as { diff?: DiffDetail }).diff;
  if (!d) return null;
  if (d.many_files)
    return (
      <p className={styles.idiff} data-testid="diff">
        <span className={styles.wdiff}>
          <span className={styles.dfm}>
            <WarnIcon />
            100+ files
          </span>
          <Lines d={d} />
        </span>
      </p>
    );
  const excluded = d.excluded && d.excluded.added + d.excluded.removed > 0 ? d.excluded : null;
  const kinds = Array.isArray(d.kinds) ? d.kinds : [];
  if (!kinds.length && !excluded) return null;
  return (
    <p className={styles.idiff} data-testid="diff">
      {kinds.map((k) => (
        <span key={k.name} className={styles.wdiff}>
          <span className={styles.dfk} title={k.name}>
            {k.name}
          </span>
          <Lines d={k} />
        </span>
      ))}
      {excluded ? (
        <span className={styles.wdiff}>
          <span>対象外</span>
          <Lines d={excluded} />
        </span>
      ) : null}
    </p>
  );
}

/* ---------- 列 ---------- */

/** 列の形。one は 1 列、cls は列のクラス（IssuesView が決める）、live は 1 列で見えている列か（☰ に id を付ける）。 */
export type ColumnShape = { one: boolean; cls: string; live: boolean; menu: boolean };

/** ヘッダーの右端のマージ権のスイッチ。閉じた issue と、オーナーを人格の一覧で引けない issue には出さない（ホームの issue の列と同じ home-model.ts の mergeOn）。 */
function HeadSwitch({ part }: { part: Part }) {
  const { who, merge } = useHome();
  const o = mergeOn(part, who, merge.sending);
  if (!o) return null;
  return (
    <span className={styles.hmc}>
      <MergeSwitch p={o.p} m={o.m} n={part.issue} on={o.on} busy={!!merge.sending[o.p.id]} onMerge={merge.step} />
    </span>
  );
}

/** 番号 n のヘッダーのボタンを作る関数。どれかを押している間は、どのボタンも押せない。 */
const pillOf = (acts: IssueActs, n: number) => (act: string, icon: ReactNode, text: string, said: string, press: () => void) => {
  const off = acts.busy !== null;
  return (
    <PillButton key={act} className={styles.ipill} id={`issueAct-${act}`} data-issue-act={act} aria-label={said} aria-disabled={off || undefined} aria-busy={acts.busy === n || undefined} onPress={() => !off && press()}>
      {icon}
      <span>{text}</span>
    </PillButton>
  );
};

/**
 * PR の列のヘッダーの右端のボタン。キューと対応中: 「停止」（確かめは挟まない）。オーナーなし: 「キュー」。
 * 出すのは、信頼するアカウントが作成した open な PR だけ。den が連絡係で知らせられなければ出さない。
 */
function PullActs({ n, work, acts, canAdvance }: { n: number; work: Work; acts: IssueActs; canAdvance: boolean }) {
  const pr = work.pulls.find((x) => x.number === n);
  if (!pr || pr.state !== "open" || pr.trusted !== true || !acts.ready || !canAdvance) return null;
  const pill = pillOf(acts, n);
  return (
    <div key={n} className={styles.acts} data-testid="issue-acts">
      {ownerOf(pr)
        ? pill("stop", <StopIcon />, "停止", `PR #${n} を停止する`, () => acts.stop(n, false, `PR #${n}`))
        : pill("advance", <PlayIcon />, "キュー", `PR #${n} をキューに入れる`, () => acts.advance(n, false))}
    </div>
  );
}

/**
 * イシューの列のヘッダーの右端の、まとまりごとのボタン。イシュー: 「要検討」と「キュー」（den が advance_issue を受けられなければ「要検討」だけ）。
 * 要検討: 「検討する」。外から: 「受け入れる」。キューと対応中: 「停止」（確かめは挟まない。den が連絡係で知らせられなければ出さない）。open な issue でないものには出さない。
 */
function Acts({ c, work, raw, acts, canAdvance }: { c: Contents; work: Work; raw: Work; acts: IssueActs; canAdvance: boolean }) {
  const it = work.issues.find((i) => i.number === c.n);
  if (!it || !acts.ready) return null;
  const n = it.number;
  const pill = pillOf(acts, n);
  // 受け入れた値が list_work に届く前（list_work ではまだ「外から」）か。引き継がないと、行が「外から」へ跳ね戻る
  const was = raw.issues.find((i) => i.number === n);
  const accepted = was?.external === true;
  let pills: ReactNode;
  if (it.external === true) pills = pill("accept", <ShieldIcon />, "受け入れる", `#${n} を受け入れる`, () => acts.accept(n));
  else if (it.later === true) pills = pill("review", <TalkIcon />, "検討する", `#${n} の検討を頼む`, () => acts.review(n));
  else if (!ownerOf(it))
    pills = (
      <>
        {pill("later", <UndoIcon />, "要検討", `#${n} を要検討にする`, () => acts.later(n, accepted))}
        {canAdvance ? pill("advance", <PlayIcon />, "キュー", `#${n} をキューに入れる`, () => acts.advance(n, accepted)) : null}
      </>
    );
  else if (canAdvance) pills = pill("stop", <StopIcon />, "停止", `#${n} を停止する`, () => acts.stop(n, accepted));
  else return null;
  return (
    <div key={`${n}:${it.external ? "ext" : it.later ? "later" : "now"}`} className={styles.acts} data-testid="issue-acts">
      {pills}
    </div>
  );
}

/** 列を下に引いたときの読み直し（PullReload.tsx）。run は読み直し（読めなければ投げる）、failed は読めなかったときのトーストの文。 */
type Reload = { run: () => Promise<unknown>; failed: string };

/**
 * 列の枠。ヘッダー（1 列では左端に ☰）と、中をスクロールする箱。key は作り直しの鍵（選んだものが替わったら一番上から見せる）。
 * reload があれば、カードを下に引いて読み直せる。
 */
function Column({ shape, label, pane, head, end, scrollKey, id, children, onScroll, testId, reload }: { shape: ColumnShape; label: string; pane: string; head: ReactNode; end?: ReactNode; scrollKey: string; id: string; children: ReactNode; onScroll?: (e: UIEvent<HTMLDivElement>) => void; testId: string; reload?: Reload }) {
  const card = (
    <div className={styles.card}>
      <div key={scrollKey} className={styles.scroll} id={id} data-scroll="" onScroll={onScroll}>
        {children}
      </div>
    </div>
  );
  return (
    <section className={shape.cls} data-pane={pane} aria-label={label} data-testid={testId}>
      <Head title={head} live={shape.live} plain noMenu={!shape.menu} column={shape.one ? undefined : "detail"} testId={`${pane}-head`}>
        {end ? <span className={styles.end}>{end}</span> : null}
      </Head>
      {reload ? (
        // 選んだものが替わったら作り直し、前の番号のずれと輪を残さない
        <PullReload key={scrollKey} onReload={reload.run} failed={reload.failed}>
          {card}
        </PullReload>
      ) : (
        card
      )}
    </section>
  );
}

/** 列のヘッダーの中身（アイコン、番号、右端の部品）。 */
function Bar({ icon, n, green = false }: { icon: ReactNode; n: number; green?: boolean }) {
  return (
    <span className={styles.bar}>
      {icon ? <span className={styles.barIc}>{icon}</span> : null}
      <span className={styles.hno}>{`#${n}`}</span>
      {green ? <AllGreenMark /> : null}
    </span>
  );
}

export type ColumnProps = { d: Detail; work: Work; raw: Work; shape: ColumnShape; personas: Persona[]; acts: IssueActs; canAdvance: boolean; onPickPull: (n: number) => void; pullOpen: boolean; setPullOpen: (open: boolean) => void };

/** イシューの列を引いたときの読み直し。本文とログを読み、本文を読めなかったときだけ投げる（ログだけ読めなくても知らせない。前のログのまま）。 */
async function reloadIssue(d: Detail): Promise<void> {
  const [body] = await Promise.allSettled([d.body.reload(), d.log.reload()]);
  if (body.status === "rejected") throw body.reason;
}

/**
 * イシューの列。どの一覧にもない番号は、ログか本文を読めるまで状態が分からないので、状態のアイコンと PR のリストを出さない。閉じていて PR が分からないときも、PR のリストを出さない。
 * 「外から」の issue は、PR があるときだけ PR のリストを出す（「PR はまだ」は受け入れてから出す）。
 */
export function IssueCol({ d, work, raw, shape, personas, acts, canAdvance, onPickPull }: ColumnProps) {
  const c = d.c!;
  const { n, it, prs, part, known } = c;
  const b = d.body.data?.issue;
  const title = it.title ?? b?.title ?? "";
  const external = it.external === true;
  const list = prs.length || (known && part.closed_at == null && !external);
  // 閉じた issue のアイコンは、PR をマージしたかを見ずに閉じた理由で決める（「完了」の行とそろえる）
  const head = <Bar icon={known ? <IssueMark i={{ ...part, pulls: [] }} /> : null} n={n} />;
  const end = (
    <>
      <Acts c={c} work={work} raw={raw} acts={acts} canAdvance={canAdvance} />
      <HeadSwitch part={part} />
    </>
  );
  return (
    <Column shape={shape} label="イシュー" pane="issue" head={head} end={end} scrollKey={`${work.repo}#${n}`} id="issueScroll" testId="issue-col" reload={{ run: () => reloadIssue(d), failed: `#${n} を読み直せませんでした` }}>
      <div className={styles.hd}>
        <TitleRow title={title} url={httpUrl(it.url)} n={n} />
        {part.owner ? <OwnerRow i={part} className={styles.owner} /> : null}
        {list ? (
          <Box className={styles.prs}>
            {prs.length ? prs.map((pr) => <PullPick key={pr.number} pr={pr} part={part} on={pr === c.shown} onPick={onPickPull} />) : <div className={`${styles.pick} ${styles.nopr}`}>PR はまだ</div>}
          </Box>
        ) : null}
      </div>
      <BodyMarkdown body={d.body} id="repoIssueBody" />
      <Reviews list={issueRounds(c, d.findings, d.repoFull)} part={part} />
    </Column>
  );
}

/**
 * PR の列。一覧で PR を選んだときは、ヘッダーに「停止」か「キュー」とマージ権のスイッチ（どちらも信頼するアカウントが立てたものだけ）、タイトルの下にオーナーを置く。
 */
export function PullCol({ d, work, shape, personas, acts, canAdvance, pullOpen, setPullOpen }: ColumnProps) {
  const c = d.c!;
  const pr = c.shown!;
  const full = d.full!;
  const b = d.pullBody.data?.issue;
  const part = c.pull ? c.part : pullPart(c.part, full);
  const title = full.title ?? b?.title ?? "";
  const end =
    c.pull && c.it.trusted === true ? (
      <>
        <PullActs n={pr.number} work={work} acts={acts} canAdvance={canAdvance} />
        <HeadSwitch part={c.part} />
      </>
    ) : null;
  const head = <Bar icon={<IssueMark i={part} />} n={pr.number} green={full.all_green === true} />;
  return (
    <Column shape={shape} label="PR" pane="pull" head={head} end={end} scrollKey={`${work.repo}#${c.n}:${pr.number}`} id="pullScroll" testId="pull-col" reload={{ run: () => d.pullBody.reload(), failed: `PR #${pr.number} を読み直せませんでした` }}>
      <div className={styles.hd}>
        <TitleRow title={title} url={httpUrl(full.url) ?? httpUrl(b?.url)} n={pr.number} />
        <PullMeta pr={full} personas={personas} />
        {c.pull && c.part.owner ? <OwnerLine owner={c.part.owner} personas={personas} /> : null}
        <Diff pr={full} />
      </div>
      <ClippedBody body={d.pullBody} open={pullOpen} onOpen={setPullOpen} />
      <Reviews list={pullRounds(c, pr, d.findings, d.repoFull)} part={part} />
    </Column>
  );
}

/** 選んだ番号の中身がまだない（一覧が届いていない）ときの、番号だけのイシューの列（1 列）。 */
export function BareCol({ n, shape, repo }: { n: number; shape: ColumnShape; repo: string }) {
  return (
    <Column shape={shape} label="イシュー" pane="issue" head={<Bar icon={null} n={n} />} scrollKey={`${repo}#${n}`} id="issueScroll" testId="issue-col">
      {null}
    </Column>
  );
}

/**
 * ログの列。ヘッダーに記録を集めた条件を、引いた番号、閉じる PR の番号、ブランチ名の順にピルで並べる。PR とブランチは、den が返したものから出す（読むまでは番号だけ）。
 * 下の端に近づいたら、古い記録を読み足す。
 */
export function LogCol({ d, work, n, shape, failedList }: { d: Detail | null; work: Work | null; n: number; shape: ColumnShape; failedList: boolean }) {
  const logN = work ? logNumber(work, n) : n;
  const held = d?.log.data ?? null;
  const item = held?.item ?? null;
  const pulls = Array.isArray(item?.pulls) ? item.pulls : [];
  const branches = [...new Set([item?.branch, ...pulls.map((p) => p.branch)].filter((b): b is string => typeof b === "string" && !!b))];
  const scroll = useRef<HTMLDivElement | null>(null);
  const near = () => {
    const el = scroll.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < LOG_NEAR) void d?.log.older();
  };
  // 読み足した後もまだ下の端に近ければ（ログが短いなど）、続けて読む
  useEffect(() => {
    if (held?.more) near();
  });
  const head = (
    <span className={styles.logHead}>
      <span className={styles.lic}>
        <RadarIcon />
      </span>
      <ul className={styles.pills} aria-label="記録を集めた条件">
        {[...new Set([logN, ...pulls.map((p) => p.number)])].map((x) => (
          <li key={`n${x}`} className={styles.pill}>{`#${x}`}</li>
        ))}
        {branches.map((b) => (
          <li key={`b${b}`} className={`${styles.pill} ${styles.br}`} title={b}>
            {b}
          </li>
        ))}
      </ul>
    </span>
  );
  let body: ReactNode;
  // 一覧（list_work）を読めていなければ、引く番号が決まらないのでログも読めない
  if (!held) body = <p className={styles.none}>{d?.log.failed || (!work && failedList) ? "読み込めませんでした。" : "読み込み中…"}</p>;
  else
    body = (
      <>
        <IssueLogFeed i={{ repo_full: work?.repo_full ?? "", ...(item ?? {}), repo: work?.repo ?? "", issue: logN, events: held.events } as Part} />
        {held.more ? (
          <div className={styles.older} role="status">
            <Spin />
            続きを読み込んでいます
          </div>
        ) : null}
      </>
    );
  return (
    <section className={shape.cls} data-pane="log" aria-label="イシューのログ" data-testid="log-col">
      <Head title={head} live={shape.live} plain noMenu={!shape.menu} column={shape.one ? undefined : "detail"} testId="log-head" />
      <div className={styles.card}>
        <div key={`${work?.repo}#${logN}`} ref={scroll} className={`${styles.scroll} ${styles.logScroll}`} id="issueLogScroll" data-scroll="" onScroll={near}>
          {body}
        </div>
      </div>
    </section>
  );
}

export type { FindingsOf };
