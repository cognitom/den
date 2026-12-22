// ホームの issue の列。対応中の issue と直近に閉じた issue を 1 本ずつ。
// 見出し（アイコン・リポジトリ・番号）、カード（タイトル、オーナー、PR の枠）、結んだ記録と質問とレビューの指摘の回を新しい順に。
// PR の行には、オールグリーンの印と変化量を添え、PR の枠の右にオーナーのマージ権のスイッチを置く。
import { type ReactNode, useState } from "react";
import { actLabel } from "./talk-kinds.js";
import { usePort } from "./data.ts";
import { LongPressMenu, MenuItem } from "./Menu.tsx";
import { toast } from "./Toast.tsx";
import { failedText } from "./work-data.ts";
import { LIAISON_NAME, isLiaison, withLines } from "./timeline.js";
import { Badge } from "./Badge.tsx";
import { Box } from "./Card.tsx";
import type { DiffSize, Finding, Rec, WorkingIssue } from "./den.ts";
import { type FeedEntry, type People, issueFeed, issueUrl, isClosed, isPull, knownTags, lineStamp, mergeOn, roundHead } from "./home-model.ts";
import { AllGreenMark, IssueDoneIcon, IssueIcon, IssueSkipIcon, MergedIcon, PrClosedIcon, PrIcon, TagIcons } from "./icons.tsx";
import { Diff, MergeSwitch, Waiting } from "./IssueList.tsx";
import { ExtLink, Linked, PersonaLink, To, goInside } from "./Linked.tsx";
import { Pressable } from "./Pressable.tsx";
import { rel } from "./Shell.tsx";
import { Digest, Emoji, isPicked, openOf, useHome } from "./Timeline.tsx";
import styles from "./IssueColumn.module.css";

/** リポジトリのメインの絵文字と表示名。 */
export function repoName(i: WorkingIssue, who: People) {
  const main = who.mainOf(i.repo);
  return { emoji: main ? main.emoji : "💻", name: main ? main.display_name : i.repo };
}
/** 列の名前（読み上げと 1 列のタブ）。 */
export const issueLabel = (i: WorkingIssue, who: People) => `${repoName(i, who).name}${isPull(i) ? " PR" : ""} #${i.issue}`;

/**
 * issue の列のアイコン。対応中は issue のアイコン（--ok）。直近に閉じたものは、PR をマージしたものはマージ（--merged）、
 * 見送り（not_planned）は丸に斜線（--muted）、完了と理由が分からないものは丸囲みのチェック（--merged）。着手した PR は PR のアイコン。
 */
export function IssueMark({ i, tab = false }: { i: WorkingIssue; /** 1 列の下のタブに置く（対応中の issue はタブの字の色で描く）。 */ tab?: boolean }) {
  let tone = "ok";
  let icon: ReactNode = <IssueIcon />;
  if (isPull(i)) {
    if (i.pull_state === "merged") [tone, icon] = ["merged", <MergedIcon />];
    else if (isClosed(i) || i.pull_state === "closed") [tone, icon] = ["shut", <PrClosedIcon />];
    else [tone, icon] = [i.draft === true ? "shut" : "ok", <PrIcon />];
  } else if (isClosed(i)) {
    if ((i.pulls ?? []).some((pr) => pr.state === "merged")) [tone, icon] = ["merged", <MergedIcon />];
    else if (i.state_reason === "not_planned") [tone, icon] = ["shut", <IssueSkipIcon />];
    else [tone, icon] = ["merged", <IssueDoneIcon />];
  }
  return (
    <span className={styles.hic} data-tone={tab && tone === "ok" && !isPull(i) ? "plain" : tone} aria-hidden="true">
      {icon}
    </span>
  );
}

/** issue（PR）のイシューの詳細へのリンク。 */
function IssueTo({ i, className, children }: { i: WorkingIssue; className?: string; children: ReactNode }) {
  const { who } = useHome();
  const t = who.refTarget({ repo: i.repo_full, number: i.issue, pr: isPull(i) }, null);
  if (!t) return <span className={className}>{children}</span>;
  return (
    <To href={t.href} inside={t.inside} className={className}>
      {children}
    </To>
  );
}

/** issue の見出しの中身。「⊙ 🦊 den #618」。着手した PR は後ろに「PR」のピル。押すと、その issue のイシューの詳細を開く。 */
export function IssueHead({ i }: { i: WorkingIssue }) {
  const { who } = useHome();
  const r = repoName(i, who);
  return (
    <IssueTo i={i} className={styles.hhead}>
      <IssueMark i={i} />
      <span className={styles.hrepo}>{`${r.emoji} ${r.name}`}</span>
      <span className={styles.hno}>{`#${i.issue}`}</span>
      {isPull(i) ? <Badge tone="pill">PR</Badge> : null}
    </IssueTo>
  );
}

/** PR の状態の言い方。open の PR にはバッジを出さない。 */
const PR_STATE: Record<string, { word: string | null; icon: ReactNode }> = {
  open: { word: null, icon: <PrIcon /> },
  merged: { word: "マージ", icon: <MergedIcon /> },
  closed: { word: "閉じた", icon: <PrClosedIcon /> },
};

/** マージ先がデフォルトブランチ以外なら「→ ブランチ」のバッジ。 */
const BaseTag = ({ base }: { base?: string | null }) =>
  typeof base === "string" && base ? (
    <span className={styles.base}>
      <Badge tone="warn" title={`マージ先 ${base}`}>{`→ ${base}`}</Badge>
    </span>
  ) : null;

type PullLook = { number: number; state: string; base?: string | null; draft?: boolean; diff?: DiffSize; green?: boolean };

/**
 * PR の 1 行。押すと、この列の issue のイシューの詳細を開く。番号の後ろに、オールグリーンなら緑の丸のチェック、変化量（ファイルが 100 を超えれば「100+ files」だけ）、
 * マージ先がデフォルトブランチ以外ならそのバッジ。右端に状態のバッジ。
 */
function PullRow({ i, pr }: { i: WorkingIssue; pr: PullLook }) {
  const s = PR_STATE[pr.state] ?? PR_STATE.open!;
  const tag = s.word ? <span className={styles.hst} data-state={pr.state}>{s.word}</span> : pr.draft ? <span className={styles.hst} data-state="draft">ドラフト</span> : null;
  return (
    <IssueTo i={i} className={styles.hpr}>
      {s.icon}
      <span>{`PR #${pr.number}`}</span>
      {pr.green ? <AllGreenMark /> : null}
      <Diff d={pr.diff} home />
      <BaseTag base={pr.base} />
      {tag}
    </IssueTo>
  );
}

/** PR の枠の右の欄のマージ権のスイッチ。閉じた issue と、オーナーを人格の一覧で引けない issue には出さない（home-model.ts の mergeOn）。 */
function MergeCell({ i }: { i: WorkingIssue }) {
  const { who, merge } = useHome();
  const o = mergeOn(i, who, merge.sending);
  if (!o) return null;
  return (
    <div className={styles.hmc} data-testid="home-merge">
      <MergeSwitch p={o.p} m={o.m} n={i.issue} on={o.on} busy={!!merge.sending[o.p.id]} onMerge={merge.step} />
    </div>
  );
}

/**
 * カードのオーナーの行。「オーナー 🦊 den」と、名前のすぐ後ろに止めている issue を待つ「#53 待ち」（#1397。open な issue だけ）。
 * ホームの issue の列のカードと、イシューの詳細で使う。className は行の余白（ホームのカードなら省く）。
 */
export function OwnerRow({ i, className = styles.howner }: { i: WorkingIssue; className?: string }) {
  const { who } = useHome();
  const owner = who.who(i.owner?.id) ?? { emoji: "💻", name: i.owner?.name ?? "" };
  return (
    <div className={`${className} ${styles.orow}`} data-testid="owner">
      <span className={styles.oname}>{`オーナー ${owner.emoji} ${owner.name}`}</span>
      {isPull(i) || isClosed(i) ? null : <Waiting blockers={i.blocked_by} full={i.repo_full} />}
    </div>
  );
}

/** カード。タイトル、オーナー、PR の枠（左に PR の行を縦に並べ、右にマージ権のスイッチ）。 */
function IssueCard({ i }: { i: WorkingIssue }) {
  const pulls = i.pulls ?? [];
  let prs: ReactNode;
  if (isPull(i)) {
    // 閉じ方が分からない閉じた PR は、見出しのアイコン（IssueMark）とそろえて閉じた形にする
    const state = i.pull_state ?? (isClosed(i) ? "closed" : "open");
    prs = <PullRow i={i} pr={{ number: i.issue, state, base: i.non_default_base, draft: i.draft === true, diff: i.diff, green: i.all_green === true }} />;
  } else if (pulls.length) prs = pulls.map((pr) => <PullRow key={pr.number} i={i} pr={{ number: pr.number, state: pr.state, base: pr.non_default_base, diff: pr.diff, green: pr.all_green === true }} />);
  else prs = <div className={`${styles.hpr} ${styles.nopr}`}>PR はまだ</div>;
  return (
    <div className={styles.hcard}>
      <IssueTo i={i} className={styles.htitle}>
        {i.title || `#${i.issue}`}
      </IssueTo>
      <OwnerRow i={i} />
      <Box className={styles.hprs} data-testid="home-prs">
        <div className={styles.hprl}>{prs}</div>
        <MergeCell i={i} />
      </Box>
    </div>
  );
}

/** 指摘の状態の字とマーク。 */
const mark = (d: ReactNode) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const FINDING_LOOK: Record<string, { label: string; svg: ReactNode }> = {
  open: { label: "未定", svg: mark(<><path d="M7.2 7.4a2.9 2.9 0 1 1 3.9 2.7c-.7.3-1.1.9-1.1 1.6v.5" /><path d="M10 15.2v.1" /></>) },
  accepted: { label: "採用", svg: mark(<path d="M10 4v12M4 10h12" />) },
  fixed: { label: "直した", svg: mark(<path d="M4 10.5l4 4 8-9" />) },
  declined: { label: "見送り", svg: mark(<path d="M5 10h10" />) },
  split: { label: "別イシューに", svg: mark(<><path d="M6 14l8-8" /><path d="M7.5 6H14v6.5" /></>) },
};

/** 指摘の出どころ。レビュースキル、人格は絵文字と名前（issue のリポジトリの人格から名前で引く）、利用者は名前。 */
function sourceOf(f: Finding, i: WorkingIssue, who: People, personas: { id: string; repo: string; display_name: string; role: string | null }[]) {
  if (f.source === "skill") return "レビュースキル";
  if (f.source === "persona") {
    const named = (x: { display_name: string; role: string | null }) => (x.role ? `${x.display_name}/${x.role}` : x.display_name) === f.source_name;
    const p = f.source_name ? personas.find((x) => x.repo === i.repo && named(x)) ?? personas.find(named) : null;
    const w = p ? who.who(p.id) : null;
    return w ? `${w.emoji} ${w.name}` : f.source_name || "人格";
  }
  return f.source_name || "利用者";
}

/** 分けた先の issue のリンク。 */
function SplitLink({ text, repoFull }: { text: string; repoFull: string }) {
  const m = /^([\w.-]+\/[\w.-]+)?#(\d+)$/.exec(text);
  const repo = m && (m[1] || repoFull);
  return m && repo ? (
    <a href={`https://github.com/${repo}/issues/${m[2]}`} target="_blank" rel="noopener">
      {text}
    </a>
  ) : (
    <>{text}</>
  );
}

/**
 * 回の PR が open か。PR のない回は open とみなし、PR の状態が分からない回は open でないとみなす（den の accept_finding も断る）。
 * 着手した PR（kind が pull）はその状態、ほかは issue を閉じる PR の中から引く。
 */
function pullOpen(pr: number | null | undefined, i: WorkingIssue): boolean {
  if (typeof pr !== "number") return true;
  if (i.kind === "pull" && i.issue === pr) return i.pull_state === "open";
  return (i.pulls ?? []).some((p) => p.number === pr && p.state === "open");
}

/** 見送りの指摘を替える先（長押しのメニューの項目）。採用は accept_finding、別イシューは split_finding。 */
const DECLINED_TO = {
  accepted: { tool: "accept_finding", label: "採用に替える", failed: "採用への切り替え" },
  split: { tool: "split_finding", label: "別イシューに", failed: "別イシューへの切り替え" },
} as const;

/**
 * 指摘の 1 件。マーク、指し方（#622-a）と要約、見送りの理由・分けた先、状態のバッジと出どころ。
 * 見送りの指摘は、行を長押しするとメニューを開く。回の PR が open なら「＋ 採用に替える」（#1416）と「↗ 別イシューに」（#1443）、
 * マージしたか閉じた PR（採用しても直しを入れる先がない）と状態の分からない PR なら「↗ 別イシューに」だけ。PR のない回は両方。
 * 選ぶと den が替え、その指摘の回を記録した人格に連絡係で知らせる（accept_finding・split_finding）。別イシューは分けた先のないまま替え、人格が issue を立てて入れる。
 * 替えた後は den が返した指摘（理由は「見送りから採用に替えました。<人格> に知らせました」など）を、指摘を読み直すまで出す。
 * 読み直した指摘が替えた時より後に変わっていれば（人格が set_finding で見送りに戻したなど）、読み直した指摘を出す。
 */
function FindingRow({ f: given, i, pr }: { f: Finding; i: WorkingIssue; pr?: number | null }) {
  const { who } = useHome();
  const port = usePort();
  const [sending, setSending] = useState(false);
  const [changed, setChanged] = useState<Finding | null>(null);
  // 替えた時刻が分からない指摘（updated_at のない答え）は、読み直した指摘に任せる
  const newer = changed && typeof changed.updated_at === "number" && !((given.updated_at ?? 0) > changed.updated_at);
  const f = changed && newer && given.state === "declined" ? changed : given;
  const st = FINDING_LOOK[f.state] ? f.state : "open";
  const look = FINDING_LOOK[st]!;
  const ref = String(f.ref || "");
  const cut = ref.lastIndexOf("-");
  const why =
    st === "declined" && f.reason ? (
      `見送り: ${f.reason}`
    ) : st === "split" && f.split_to ? (
      <>
        分けた先: <SplitLink text={f.split_to} repoFull={i.repo_full} />
        {f.reason ? `（${f.reason}）` : ""}
      </>
    ) : (
      f.reason || null
    );
  const body = (
    <>
      <span className={styles.fmk} data-state={st} role="img" aria-label={look.label}>
        {look.svg}
      </span>
      <div className={styles.hfb}>
        <p className={styles.hfs}>
          {cut > 0 ? (
            <span className={styles.frf}>
              {ref.slice(0, cut + 1)}
              <b>{ref.slice(cut + 1)}</b>
            </span>
          ) : null}
          {f.summary}
        </p>
        {why ? <p className={styles.fwhy}>{why}</p> : null}
        <p className={styles.hfm}>
          <span className={styles.fst} data-state={st}>
            {look.label}
          </span>
          <span>{sourceOf(f, i, who, who.all)}</span>
        </p>
      </div>
    </>
  );
  if (st !== "declined") {
    return (
      <li className={styles.hfr} data-ref={ref}>
        {body}
      </li>
    );
  }
  const change = (to: keyof typeof DECLINED_TO) => {
    if (sending) return;
    setSending(true);
    port
      .call<{ finding?: Finding }>(DECLINED_TO[to].tool, { repo: i.repo, finding: ref })
      .then(({ payload }) => {
        if (payload?.finding && payload.finding.state === to) setChanged(payload.finding);
      })
      .catch((error: unknown) => toast(failedText(error, DECLINED_TO[to].failed)))
      .finally(() => setSending(false));
  };
  const items = pullOpen(pr, i) ? (["accepted", "split"] as const) : (["split"] as const);
  return (
    <li data-ref={ref}>
      <LongPressMenu
        label="見送りの指摘"
        target={body}
        targetLabel={`${ref} ${f.summary}`}
        className={`${styles.hfr} ${styles.hold}`}
        isDisabled={sending}
        onAction={(key) => change(key === "split" ? "split" : "accepted")}
        surface="flag"
      >
        {items.map((to) => (
          <MenuItem key={to} id={to} textValue={DECLINED_TO[to].label}>
            <span className={styles.declto} data-state={to} aria-hidden="true">
              {FINDING_LOOK[to]!.svg}
            </span>
            {DECLINED_TO[to].label}
          </MenuItem>
        ))}
      </LongPressMenu>
    </li>
  );
}

/**
 * レビューの 1 回のカード。太字の見出しと、指摘を 1 件ずつ。指摘がなければ見出しだけ。
 * timed なら、見出しの右端に記録した時刻を出す（点線を入れない、リポジトリのイシューの画面の列）。
 */
export function RoundCard({ r, i, timed = false }: { r: NonNullable<WorkingIssue["findings"]>[number]; i: WorkingIssue; timed?: boolean }) {
  const list = Array.isArray(r.findings) ? r.findings : [];
  return (
    <li className={styles.hrv} data-round={r.round}>
      <Box padded>
        <p className={styles.hrvh}>
          <span className={styles.hrvt}>{roundHead(r)}</span>
          {timed ? <span className={styles.htm}>{rel(r.at)}</span> : null}
        </p>
        {list.length ? (
          <ul className={styles.hrvl}>
            {list.map((f) => (
              <FindingRow key={f.ref} f={f} i={i} pr={r.pr} />
            ))}
          </ul>
        ) : null}
      </Box>
    </li>
  );
}

/** 「古い回はイシューの詳細で」。押すと、その issue をリポジトリのイシューで選ぶ。リポジトリの人格が一覧にいなければ字だけ。 */
function OlderRounds({ i }: { i: WorkingIssue }) {
  const { who } = useHome();
  const text = "古い回はイシューの詳細で";
  return <li className={styles.hfold}>{who.mainOf(i.repo) ? <a className={styles.hfopen} href={issueUrl(i.repo, i.issue)} onClick={goInside}>{text}</a> : <span>{text}</span>}</li>;
}

/** 投稿にする記録。メッセージと GitHub の記録。ほかは 1 行。 */
const isPost = (e: Rec) => e.kind === "talk" || e.kind === "github" || e.kind === "pr";

/**
 * 行の文。押すと記録の詳細を開く（行のどこを押しても開くが、フォーカスと読み上げは文が受ける）。押せる要素は Pressable.tsx で、文の中のリンクから始まった押下は開かない。
 */
function OpenText({ open, className, children }: { open: { id: string; seq: number } | null; className?: string; children: ReactNode }) {
  const { onOpen } = useHome();
  if (!open) return <span className={className}>{children}</span>;
  return (
    <Pressable className={className} onPress={() => onOpen(open.id, open.seq)}>
      {children}
    </Pressable>
  );
}

/** 押すと記録の詳細を開く行（li）。文（OpenText）とリンク・ボタンの押下は、それぞれに任せる。詳細に出している行は、地を --fill にして左端に --accent の線を引く。 */
function PressRow({ open, className, children }: { open: { id: string; seq: number } | null; className?: string; children: ReactNode }) {
  const { onOpen, picked } = useHome();
  return (
    <li className={className} data-open={open ? "" : undefined} data-record={open?.id} data-record-seq={open?.seq} data-picked={isPicked(open, picked) || undefined} onClick={open ? (e) => { if (!(e.target as Element).closest("a, button, [role=button]")) onOpen(open.id, open.seq); } : undefined}>
      {children}
    </li>
  );
}

/** 投稿。アバター、名前（den の人格ならリンク）と見出し、文。 */
function Post({ w, id, meta, text, ext, open }: { w: { emoji: string; name: string; online: boolean; shared?: boolean }; id: string | null | undefined; meta: ReactNode; text: ReactNode; ext?: ReactNode; open: { id: string; seq: number } | null }) {
  const { who } = useHome();
  return (
    <PressRow open={open} className={styles.hp}>
      <span className={styles.hav} aria-hidden="true">
        <Emoji w={{ ...w, online: w.online }} />
        {w.online ? <i /> : null}
      </span>
      <div className={styles.hpb}>
        <div className={styles.hpm}>
          <PersonaLink id={id} who={who} className={styles.hpn} title={w.name}>
            {w.name}
          </PersonaLink>
          {meta}
        </div>
        <div className={styles.hpx}>
          <OpenText open={open} className={styles.hpt}>
            {text}
          </OpenText>
          {ext ? <> {ext}</> : null}
        </div>
      </div>
    </PressRow>
  );
}

/** 並びの 1 件。 */
function FeedItem({ x, i }: { x: FeedEntry; i: WorkingIssue }) {
  const { who } = useHome();
  if ("r" in x) {
    const oldest = i.findings_more === true && x.r.round === Math.min(...(i.findings ?? []).map((f) => f.round));
    return (
      <>
        <RoundCard r={x.r} i={i} />
        {oldest ? <OlderRounds i={i} /> : null}
      </>
    );
  }
  if ("q" in x) {
    const w = who.who(x.q.persona) ?? { emoji: "💻", name: x.q.persona, online: false };
    return <Post w={w} id={x.q.persona} meta={<span className={styles.tg} data-tag="">質問</span>} text={<Linked text={x.q.text} persona={x.q.persona} who={who} />} open={null} />;
  }
  const e = x.e;
  const open = e.scope !== "den" || e.kind === "talk" ? openOf(e, who, i.repo) : null;
  const ownerEmoji = who.ownerOf(e).emoji;
  if (isLiaison(e)) {
    return (
      <PressRow open={open} className={styles.hl}>
        <span className={styles.hle} aria-hidden="true">{ownerEmoji}</span>
        <OpenText open={open} className={styles.hlt}>
          {`${LIAISON_NAME}から`} <Digest e={e} who={who} />
        </OpenText>
      </PressRow>
    );
  }
  const w = e.kind === "talk" ? who.speakerOf(e) : who.ownerOf(e, i.repo);
  const from = e.kind === "talk" && e.direction === "received" ? e.peer : e.scope === "repo" || e.scope === "den" ? w.main : e.persona;
  const persona = who.refPersona(e, i.repo);
  const ext = <ExtLink target={who.extTarget(e, persona)} />;
  if (isPost(e)) {
    if (e.kind === "talk") {
      const toId = e.direction === "received" ? e.persona : e.peer;
      const to = e.direction === "received" ? who.ownerOf(e) : who.peerOf(e);
      const act = actLabel(e.act) as string;
      const meta = (
        <>
          <span className={styles.ta}>{`→ ${to.emoji}`}</span>{" "}
          <PersonaLink id={toId} who={who} className={styles.to} title={to.name}>
            {to.name}
          </PersonaLink>
          {act ? <span className={styles.tg} data-tag="">{act}</span> : null}
        </>
      );
      return <Post w={w} id={from} meta={meta} text={<Digest e={e} who={who} />} open={open} />;
    }
    const pext = <ExtLink target={who.extTarget(e, persona)} className={styles.pext} />;
    return <Post w={w} id={from} meta={<span className={styles.tg} data-tag="">GitHub</span>} text={<Linked text={e.text} persona={persona} who={who} />} ext={pext} open={open} />;
  }
  const tags = knownTags(e);
  const weight = tags.includes("danger") ? "danger" : undefined;
  return (
    <PressRow open={open} className={styles.hl}>
      <span className={styles.hle} aria-hidden="true">
        <Emoji w={w} />
      </span>
      <TagIcons tags={tags} />
      <OpenText open={open} className={[styles.hlt, e.kind === "command" && styles.mono, weight && styles.danger].filter(Boolean).join(" ")}>
        <Linked text={e.text} persona={persona} who={who} />
      </OpenText>
      {ext}
    </PressRow>
  );
}

type Line = { kind: "line"; key: string; at: number; day: boolean };

/** 並び（点線を入れたもの）。なければ「結んだ動きはまだありません。」。 */
function Feed({ feed, i }: { feed: (FeedEntry | Line)[]; i: WorkingIssue }) {
  return feed.length ? (
    <ul className={styles.hfeed}>
      {feed.map((x) =>
        "kind" in x && x.kind === "line" ? (
          <li key={x.key} className={styles.line} data-kind="line">
            <span>{lineStamp(x.at, x.day)}</span>
          </li>
        ) : (
          <FeedItem key={x.key} x={x as FeedEntry} i={i} />
        ),
      )}
    </ul>
  ) : (
    <p className={styles.hnone}>結んだ動きはまだありません。</p>
  );
}

/** issue の列の中身。カードと、結んだ記録（時間が空いた所に点線と時刻。1 つ目の上は PR の枠との境目になる）。 */
export function IssueBody({ i }: { i: WorkingIssue }) {
  return (
    <>
      <IssueCard i={i} />
      <Feed feed={withLines(issueFeed(i)) as (FeedEntry | Line)[]} i={i} />
    </>
  );
}

/**
 * リポジトリのイシューの画面のログの列の並び。形は issue の列と同じで、レビューの指摘の回は出さない（イシューと PR の列に出す）。
 * 列では上にヘッダーがあるので、1 つ目の上の点線は、1 つ目が今日のものでないときだけ日付きで入れる。
 */
export function IssueLogFeed({ i, now = Date.now() }: { i: WorkingIssue; now?: number }) {
  const only = { ...i, findings: [], findings_more: false };
  const feed = withLines(issueFeed(only)) as (FeedEntry | Line)[];
  const first = feed[0];
  const today = !!first && new Date(first.at).toDateString() === new Date(now).toDateString();
  return <Feed feed={feed.length && !today ? feed : feed.slice(1)} i={only} />;
}
