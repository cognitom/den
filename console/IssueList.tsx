// リポジトリの画面のイシューの一覧（「プラン」）と、その最後の「外から」の行と、「外から」のシート。
// キュー（人格ごと。メインが先頭）、イシュー、要検討、イシューなし PR の順に並べる（work.ts の sortWork）。issue を閉じる PR は、issue の下に並べず、番号のピルにする。
// マージ権を設定している間（mergeEdit）は、キューの行の右端に ↗ の代わりにマージ権のスイッチを置き、ほかの行は薄くして押せなくする。
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { Badge } from "./Badge.tsx";
import type { Blocker, DiffSize, Merge, Persona, WorkIssue, WorkPull, WorkingItem } from "./den.ts";
import { STATE_LABEL } from "./den.ts";
import { AllGreenMark, BlockedIcon, CheckIcon, ChevronIcon, CloseIcon, ExtIcon, IssueIcon, KeyIcon, PrIcon, TagIcon, WarnIcon, WorkingIcon } from "./icons.tsx";
import { ListHead, ListRow, RowList } from "./ListRow.tsx";
import { StateDot } from "./StateDot.tsx";
import { rel } from "./Shell.tsx";
import { Switch } from "./Switch.tsx";
import { type Holder, type WorkGroups, ago, holderAt, lastRecord, normMerge, ownerOf, waitingOn } from "./work.ts";
import styles from "./IssueList.module.css";

/** GitHub の URL。http(s) でなければ null。 */
export const httpUrl = (url: unknown): string | null => (typeof url === "string" && /^https?:\/\//.test(url) ? url : null);

/** 行の 1 行目。番号（--muted）と、キューに入った PR なら番号のすぐ後ろの「PR」、タイトル。 */
export function RowTitle({ n, title, pr = false }: { n: number; title: string; pr?: boolean }) {
  return (
    <>
      <span className={styles.n}>{`#${n}`}</span>
      {pr ? (
        <span className={styles.prTag}>PR</span>
      ) : null}
      {` ${title}`}
    </>
  );
}

/** 右端の ↗。GitHub の URL がなければ何も置かない。 */
export function ExtLink({ n, url }: { n: number; url: unknown }) {
  const href = httpUrl(url);
  return href ? (
    <a href={href} target="_blank" rel="noopener" aria-label={`#${n} を GitHub で開く`}>
      <ExtIcon />
    </a>
  ) : null;
}

const count = (n: number) => Number(n).toLocaleString("en-US");
/**
 * PR の変化量。den が diff を付けた PR だけ。
 * home はホームの PR の枠（diffHome）。枠が狭いので、ファイルが 100 を超える PR では行数を出さない。
 */
function Diff({ d, home = false }: { d: DiffSize | undefined; home?: boolean }) {
  if (!d) return null;
  return (
    <span className={styles.diff}>
      {d.many_files ? (
        <span className={styles.many}>
          <WarnIcon />
          100+ files
        </span>
      ) : null}
      {home && d.many_files ? null : (
        <>
          <span className={styles.add}>{`+${count(d.added)}`}</span>
          <span className={styles.del}>{`−${count(d.removed)}`}</span>
        </>
      )}
    </span>
  );
}

/**
 * 止めている issue を待つ issue の「#53 待ち」（#1397）。open な止めている issue の番号を並べる（「#90 #92 待ち」）。番号は押せない。
 * すべて閉じたか、止めている issue がなければ出さない。full は issue のリポジトリ（owner/name）。
 */
export function Waiting({ blockers, full }: { blockers: Blocker[] | null | undefined; full: string | null | undefined }) {
  const on = waitingOn(blockers, full);
  if (!on.length) return null;
  const text = `${on.join(" ")} 待ち`;
  return (
    <Badge tone="wait" title={`${on.join("、")} が閉じるのを待っています`}>
      <BlockedIcon />
      {text}
    </Badge>
  );
}

/** マージ先がデフォルトブランチ以外の PR の「→ <ブランチ名>」。 */
const Base = ({ pr }: { pr: WorkPull }) => (pr.non_default_base ? <Badge tone="warn" title={`マージ先 ${pr.non_default_base}`}>{`→ ${pr.non_default_base}`}</Badge> : null);
const Branch = ({ pr }: { pr: WorkPull }) => (pr.branch ? <span className={styles.branch}>{pr.branch}</span> : null);

/** 人格の絵文字。リポジトリのメインのもの（一覧にいなければ 💻）。 */
function emojiOf(personas: Persona[], id: string | null): ReactNode {
  if (id === null) return <TagIcon tag="den" />;
  const p = personas.find((x) => x.id === id);
  if (!p) return "💻";
  return (personas.find((x) => x.repo === p.repo && !x.role) ?? p).emoji;
}

/**
 * PR を出した人格のバッジ。同じリポジトリのメインが出したものには出さない。名前は人格のバッジと同じ書き方で、同じリポジトリの担当は「🦊 / デザイン」、
 * ほかのリポジトリはメインの絵文字と「dotfiles」「dotfiles/担当名」。人格の一覧で引けなければ、created_by の名前（なければ id）。
 */
function Creator({ pr, personas, repo }: { pr: WorkPull; personas: Persona[]; repo: string }) {
  const id = pr.created_by?.id;
  if (!id) return null;
  const q = personas.find((p) => p.id === id);
  const main = (r: string) => personas.find((p) => p.repo === r && !p.role);
  let name: ReactNode, said: string;
  if (!q) said = name = pr.created_by?.name || id.replace("--", "/");
  else if (q.repo === repo) {
    if (!q.role) return null;
    const e = main(repo)?.emoji ?? q.emoji;
    said = `${e} ${q.role}`;
    name = (
      <>
        {`${e} `}
        <span aria-hidden="true">/</span>
        {` ${q.role}`}
      </>
    );
  } else {
    const e = main(q.repo)?.emoji ?? q.emoji;
    const full = q.role ? `${q.display_name}/${q.role}` : q.display_name;
    said = e ? `${e} ${full}` : full;
    name = said;
  }
  return (
    <Badge tone="maker" label={`${said} が作成`}>
      <span aria-hidden="true">{name}</span>
    </Badge>
  );
}

/** 同僚が立てた issue の作者。丸いプロフィール画像と、アカウント名。画像の下に頭文字を置き、読み込めなければそれを見せる。 */
function Colleague({ c }: { c: { login: string; avatar_url?: string | null } | null | undefined }) {
  const login = typeof c?.login === "string" ? c.login : "";
  if (!login) return null;
  const url = typeof c?.avatar_url === "string" && c.avatar_url.startsWith("https://avatars.githubusercontent.com/") ? c.avatar_url : "";
  return (
    <span className={styles.auth} role="img" aria-label={`${login} が作成`}>
      <span className={styles.avatar} aria-hidden="true">
        {[...login][0]!.toUpperCase()}
        {url ? <img src={url} alt="" referrerPolicy="no-referrer" decoding="async" onError={(e) => (e.currentTarget.hidden = true)} onLoad={(e) => (e.currentTarget.hidden = false)} /> : null}
      </span>
      <span className={styles.login} aria-hidden="true">
        {login}
      </span>
    </span>
  );
}

const Labels = ({ i }: { i: WorkIssue }) => (
  <>
    {(Array.isArray(i.labels) ? i.labels : []).map((l) => (
      <span key={l} className={styles.label}>
        {l}
      </span>
    ))}
  </>
);

export type IssueListProps = {
  repo: string;
  groups: WorkGroups;
  personas: Persona[];
  /** 対応中のイシュー（行に最後の記録を添える）。まだ読めていなければ undefined。 */
  working: WorkingItem[] | undefined;
  /** 選んだ行（詳細に出している番号）。 */
  selected: number | null;
  onPick: (n: number) => void;
  /** マージ権を設定しているか。 */
  mergeEdit: boolean;
  /** 送っている間のマージ権（人格の id ごと）と、足す・外す。 */
  sending: Record<string, Merge>;
  onMerge: (id: string, now: Merge, n: number, add: boolean) => void;
  /** 「外から」のシートを開いているか、開く。 */
  extOpen: boolean;
  onOpenExt: () => void;
  /** den が GitHub に問い合わせたか（一覧が空のときの文を分ける）。 */
  asked: boolean;
};

/** 「プラン」の一覧。 */
export function IssueList(props: IssueListProps) {
  const { repo, groups: g, personas, selected, onPick, mergeEdit, asked } = props;
  const now = Date.now();
  const rows: ReactNode[] = [];
  const total = g.queues.reduce((n, q) => n + q.items.length, 0);
  if (total) rows.push(<ListHead key="queue" kind="section" count={total}>キュー</ListHead>);
  for (const q of g.queues) {
    const p = q.persona;
    rows.push(
      <ListHead key={`q:${q.id}`} kind="queue" count={q.items.length} lead={p ? <StateDot state={p.state} label={STATE_LABEL[p.state] ?? p.state} /> : null}>
        {q.name}
      </ListHead>,
    );
    q.items.forEach((i, k) => rows.push(<Row key={`${g.pulled.has(i) ? "p" : "i"}${i.number}`} {...props} i={i} group="queue" pos={k + 1} now={now} />));
  }
  const section = (key: string, text: string, list: WorkIssue[], render: (i: WorkIssue) => ReactNode) => {
    if (!list.length) return;
    rows.push(<ListHead key={key} kind="section" count={list.length}>{text}</ListHead>);
    for (const i of list) rows.push(render(i));
  };
  section("now", "イシュー", g.now, (i) => <Row key={`i${i.number}`} {...props} i={i} group="now" now={now} />);
  section("later", "要検討", g.waiting, (i) => <Row key={`i${i.number}`} {...props} i={i} group="later" now={now} />);
  section("loose", "イシューなし PR", g.loose, (pr) => {
    const p = pr as WorkPull;
    const off = mergeEdit;
    return (
      <ListRow
        key={`p${p.number}`}
        icon={<PrIcon />}
        tone="ok"
        title={<RowTitle n={p.number} title={p.title} />}
        meta={
          <>
            <Creator pr={p} personas={personas} repo={repo} />
            <Branch pr={p} />
            {p.updated_at ? <span>{`· ${ago(p.updated_at, now)}`}</span> : null}
            <Diff d={p.diff} />
            <Base pr={p} />
          </>
        }
        selected={selected === p.number}
        off={off}
        onPress={() => onPick(p.number)}
        end={<ExtLink n={p.number} url={p.url} />}
      />
    );
  });
  const n = g.outside.length;
  return (
    <>
      {rows.length ? (
        <RowList tight top label="イシュー">
          {rows}
        </RowList>
      ) : (
        <p className={styles.none}>{asked ? "イシューはありません" : "den がまだ GitHub から取得していません。しばらくしてから見てください。"}</p>
      )}
      {n ? (
        <Button className={styles.extOpen} id="extOpen" data-testid="ext-open" aria-expanded={props.extOpen} aria-controls="extSheet" onPress={props.onOpenExt} isDisabled={mergeEdit}>
          <span>外から</span>
          <span className={styles.count}>{n}</span>
          <span className={styles.chev}>
            <ChevronIcon />
          </span>
        </Button>
      ) : null}
    </>
  );
}

type RowProps = IssueListProps & { i: WorkIssue; group: "queue" | "now" | "later"; pos?: number; now: number };

/**
 * 一覧の 1 行（キュー・イシュー・要検討）。受け持ちの人格は見出しに出すので、バッジはマージ権の鍵と「対応中」だけにする（この順に左端から）。
 * その後ろに閉じる PR、止めている issue を待つ「#53 待ち」、時刻の順。
 */
function Row({ repo, groups: g, personas, working, selected, onPick, mergeEdit, sending, onMerge, i, group, pos, now }: RowProps) {
  const pr = g.pulled.has(i);
  const h: Holder | null = g.main ? holderAt(g.holders, i.number) : null;
  const key = !mergeEdit && (group === "now" || group === "queue") && !!h && (h.mine || h.others.length > 0);
  const busy = Array.isArray(i.working) && i.working.length > 0;
  const when = i.updated_at ? <span>{ago(i.updated_at, now)}</span> : null;
  const pulls = pr ? [] : (g.closers.get(i.number) ?? []);
  const p = i as WorkPull;
  const rest = pr ? (
    <>
      {p.all_green ? <AllGreenMark /> : null}
      <Branch pr={p} />
      {when}
      <Diff d={p.diff} />
      <Base pr={p} />
    </>
  ) : (
    <>
      {pulls.map((n) =>
        g.greens.has(n) ? (
          <Badge key={n} tone="green" title={`PR #${n}（オールグリーン）`}>
            <PrIcon />
            {`#${n}`}
            <CheckIcon />
          </Badge>
        ) : (
          <Badge key={n} tone="pr" title={`PR #${n}`}>
            <PrIcon />
            {`#${n}`}
          </Badge>
        ),
      )}
      <Waiting blockers={i.blocked_by} full={g.full} />
      {when}
      <Labels i={i} />
    </>
  );
  const r = busy ? lastRecord(working, repo, i.number) : null;
  const note = r ? (
    <span className={styles.note} data-bad={r.bad || undefined}>
      <span className={styles.noteWho} aria-hidden="true">
        {emojiOf(personas, r.who)}
      </span>
      <span className={styles.noteText}>{r.text}</span>
      <span className={styles.noteAt}>{rel(r.at, now)}</span>
    </span>
  ) : null;
  const editing = mergeEdit && group === "queue";
  return (
    <ListRow
      icon={pr ? <PrIcon /> : <IssueIcon />}
      tone="ok"
      pos={pos}
      title={<RowTitle n={i.number} title={i.title} pr={!!pos && pr} />}
      meta={
        <>
          {key ? (
            <Badge tone="merge" label="マージ権">
              <KeyIcon />
            </Badge>
          ) : null}
          {busy ? (
            <Badge tone="persona">
              <WorkingIcon />
              対応中
            </Badge>
          ) : null}
          {rest}
        </>
      }
      note={note}
      selected={selected === i.number}
      off={mergeEdit && group !== "queue"}
      onPress={() => onPick(i.number)}
      end={editing ? <QueueSwitch i={i} pr={pr} personas={personas} sending={sending} onMerge={onMerge} /> : <ExtLink n={i.number} url={i.url} />}
    />
  );
}

/**
 * マージ権を設定している間の、キューの行のスイッチ。オンは、受け持ちの人格のマージ権（「イシュー」の許可リスト）に入っているとき。押すとその場で付け外しする。
 * キューに入った PR は、信頼するアカウントが立てたもの（trusted）だけ。受け持ちの人格を一覧で引けない行は、空けておく。
 * 受け持ちのマージ権が「すべて」なら、オンで押せない形にする（足すと、その issue だけの「イシュー」に狭まってしまう）。
 */
function QueueSwitch({ i, pr, personas, sending, onMerge }: { i: WorkIssue; pr: boolean; personas: Persona[]; sending: Record<string, Merge>; onMerge: IssueListProps["onMerge"] }) {
  const o = ownerOf(i);
  const p = o ? personas.find((x) => x.id === o.id) : undefined;
  if (!p || (pr && (i as WorkPull).trusted !== true)) return <span className={styles.gap} aria-hidden="true" />;
  const m = normMerge(sending[p.id] ?? p.merge);
  const all = m.mode === "all";
  return <MergeSwitch p={p} m={m} n={i.number} on={all || (m.mode === "issues" && m.issues.includes(i.number))} busy={!!sending[p.id]} onMerge={onMerge} />;
}

/**
 * マージ権のスイッチ。人格 p のマージ権 m に issue n が入っているか（on）。字は添えず、鍵はつまみの中に描く。
 * 「すべて」なら、オンで押せず薄くする（足すと、その issue だけの「イシュー」に狭まってしまう）。送っている間（busy）は、薄くせずに押せなくする。
 */
export function MergeSwitch({ p, m, n, on, busy, onMerge }: { p: Persona; m: Merge; n: number; on: boolean; busy: boolean; onMerge: IssueListProps["onMerge"] }) {
  const all = m.mode === "all";
  const name = p.role ? `${p.display_name}/${p.role}` : p.display_name;
  return (
    <Switch
      icon={<KeyIcon />}
      aria-label={`#${n} のマージ権（${name}${all ? "・すべて" : ""}）`}
      isSelected={on}
      isDisabled={all}
      isReadOnly={busy}
      onChange={(next) => onMerge(p.id, m, n, next)}
    />
  );
}


/** 「外から」のシート。一覧の上に重ねて、受け入れる前の issue だけを並べる。見出しの段は一覧のまとまりの見出しと同じ形で、右端に ✕。 */
export function ExtSheet({ groups: g, selected, onPick, onClose }: { groups: WorkGroups; selected: number | null; onPick: (n: number) => void; onClose: () => void }) {
  const now = Date.now();
  return (
    <section className={styles.sheet} id="extSheet" data-testid="ext-sheet" aria-label="外から">
      <div className={styles.sheetHead}>
        <h2 className={styles.sheetName}>外から</h2>
        <span className={styles.count}>{g.outside.length}</span>
        <Button className={styles.sheetClose} id="extClose" aria-label="「外から」を閉じる" onPress={onClose}>
          <CloseIcon />
        </Button>
      </div>
      <div className={styles.sheetScroll}>
        <RowList tight label="外から">
          {g.outside.map((i) => {
            const c = i.colleague ?? (i.author ? { login: i.author } : null);
            const when = i.updated_at ? ago(i.updated_at, now) : "";
            return (
              <ListRow
                key={`i${i.number}`}
                icon={<IssueIcon />}
                tone="ok"
                title={<RowTitle n={i.number} title={i.title} />}
                meta={
                  <>
                    <Colleague c={c} />
                    {when ? <span>{c?.login ? `· ${when}` : when}</span> : null}
                    <Labels i={i} />
                  </>
                }
                selected={selected === i.number}
                done
                onPress={() => onPick(i.number)}
                end={<ExtLink n={i.number} url={i.url} />}
              />
            );
          })}
        </RowList>
      </div>
    </section>
  );
}

export { Diff, Base, Branch };
