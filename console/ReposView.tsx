// リポジトリの画面（/r/<短縮名>?view=repos。レールの「リポジトリ」）。
// リポジトリごとに 1 枚のカードを並べ、全員の様子（マージ権、対応中、返事待ち、直近の記録）を見て、スイッチでオン・オフする。
// - 並びは開いたときに決め、開いている間は動かさない。後から増えたリポジトリと担当は、後ろに足す（repos-model.ts の keepOrder）。
// - ペインを並べる幅では、列を下まで埋めてから次の列へ進み、入らない列は横に送る。1 列の幅では縦に並べる。
// - カードの下の段の「設定」でリポジトリの設定を、見出しのボタンで追加・スキャン・ひと眠り（全員）を開く。どれもペインを並べる幅では真ん中のダイアログ、1 列の幅では下からのシート（Dialog.tsx）。
// - カードの下の段の「緊急停止」で、リポジトリの人格をまとめて止める確かめを開く（どの幅でも真ん中のダイアログ）。停止中はカードの中に帯と「再開」を出す（StopBand.tsx）。
// - カードの下の段の「担当を増やす」で、担当の画面と同じ「<メインの表示名> に担当を増やす」のシート（TeamSheet.tsx）を開く。どの幅でも下からのシート。
// 下書きと押した操作は repos-data.ts（App が 1 回だけ作り、画面を閉じても残す）。担当を増やすシートの書きかけは、この画面を開いている間だけ持つ。
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Button as AriaButton, Heading, Link } from "react-aria-components";
import { urlOf } from "./address.ts";
import { Button } from "./Button.tsx";
import { repoRows, rowsOf } from "./data.ts";
import { type Daemon, type Persona, type PersonaList, STATE_LABEL, isOn } from "./den.ts";
import { Dialog, DialogActions, DialogLead } from "./Dialog.tsx";
import { BellIcon, FolderIcon, GearIcon, IssueIcon, KeyIcon, MembersIcon, MoreIcon, PlusIcon, SearchIcon, StopIcon, TagIcon, WorkingIcon } from "./icons.tsx";
import { Menu, MenuItem } from "./Menu.tsx";
import { usePersonaRun } from "./members-data.ts";
import { splitsOf } from "./members-model.ts";
import { type RepoSheets, settingsFailed, useActivity, usePersonaAct, useRepoList } from "./repos-data.ts";
import { type Activity, type RepoItem, type RepoList, baseOf, draftOf, emojiOf, groupsOf, keepOrder, napAllCounts, napAllLines, repoTitle, scanItems, workingOf } from "./repos-model.ts";
import { Seg, SegItem } from "./Seg.tsx";
import { Head, rel, useShell } from "./Shell.tsx";
import { Spin } from "./Spin.tsx";
import { StopBand, isStopped } from "./StopBand.tsx";
import { Switch } from "./Switch.tsx";
import { type Draft as SplitDraft, EMPTY_DRAFT, SplitSheet } from "./TeamSheet.tsx";
import { TextField } from "./TextField.tsx";
import { toast } from "./Toast.tsx";
import { useMergeSending } from "./work-data.ts";
import { membersOf, normMerge } from "./work.ts";
import styles from "./ReposView.module.css";

const MERGE_LABEL = { none: "なし", issues: "イシュー", all: "すべて" } as const;
const label = (p: Persona) => p.role || "メイン";
const fullName = (p: Persona) => (p.role ? `${p.display_name}/${p.role}` : p.display_name);

/** リポジトリの画面。m は下書きと押した操作、list は人格の一覧（まだ届いていなければ undefined）。 */
export function ReposView({ m, list: plist }: { m: RepoSheets; list: PersonaList | undefined }) {
  const personas = plist?.personas ?? null;
  const { layout } = useShell();
  const wide = layout.wide;
  const list = useRepoList(personas);
  const activity = useActivity();
  const act = usePersonaAct(toast);
  const sending = useMergeSending();
  const online = (personas ?? []).filter((p) => p.state === "online").length;
  const split = useSplit(plist);

  // カードの並び（短縮名）と、カードの中の人格の並び（短縮名 → 人格の id）。画面を開くたび（部品を置くたび）に決め直す
  const order = useRef<string[]>([]);
  const people = useRef(new Map<string, string[]>());
  const data = list.data ?? null;
  let body: ReactNode;
  if (list.isError && !data) body = null;
  else if (!data || !personas) body = <p className={styles.empty}>読み込んでいます…</p>;
  else if (!data.repos.length) body = <p className={styles.empty}>リポジトリはまだありません。「追加」か「スキャン」で追加してください。</p>;
  else {
    const names = data.repos.map((r) => r.name);
    order.current = keepOrder(order.current, keepOrder(repoRows(personas).map((r) => r.repo).filter((n) => names.includes(n)), names));
    const byName = new Map(data.repos.map((r) => [r.name, r]));
    body = (
      <div className={styles.box}>
        <ul className={wide ? `${styles.cards} ${styles.cols}` : styles.cards} id="repoList" data-testid="repo-list">
          {order.current.map((name) => {
            const r = byName.get(name)!;
            const members = membersOf(personas, r.name);
            const ids = members.length ? keepOrder(people.current.get(r.name) ?? [], rowsOf(members).map((p) => p.id)) : [];
            people.current.set(r.name, ids);
            const shown = ids.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => !!p);
            const main = r.present ? (members.find((p) => !p.role) ?? null) : null;
            return <Card key={r.name} r={r} m={m} people={shown} daemon={plist?.daemon} activity={activity.data ?? null} failed={activity.isError} act={act} sending={sending} onSplit={main ? () => split.open(r.name) : null} />;
          })}
        </ul>
      </div>
    );
  }

  return (
    <div className={styles.view} data-testid="repos">
      <Head title="リポジトリ" tight testId="repos-head">
        <span className={styles.live} title={`オンラインの人格 ${online}`} data-testid="repos-live">
          <i aria-hidden="true" />
          {`オンライン ${online}`}
        </span>
        <Button className={wide ? `${styles.tool} ${styles.add}` : `${styles.tool} ${styles.add} ${styles.icon}`} id="repoAddOpen" aria-label="追加" onPress={m.openAdd}>
          <PlusIcon />
          {wide ? <span>追加</span> : null}
        </Button>
        {wide ? (
          <Button className={styles.tool} id="repoScanOpen" onPress={m.openScan}>
            <SearchIcon />
            <span>スキャン</span>
          </Button>
        ) : null}
        <Menu
          label="そのほかの操作"
          surface="more"
          trigger={
            <AriaButton className={styles.more} id="reposMore" aria-label="そのほかの操作">
              <MoreIcon />
            </AriaButton>
          }
          onAction={(key) => (key === "scan" ? m.openScan() : m.openNapAll())}
          disabledKeys={m.napBusy ? ["napAll"] : []}
        >
          {wide ? null : <MenuItem id="scan">スキャン</MenuItem>}
          <MenuItem id="napAll">ひと眠り（全員）</MenuItem>
        </Menu>
      </Head>
      {list.isError ? (
        <div className={styles.err} role="alert">
          <span>{failText(list.error)}</span>
          <Button small onPress={() => { void list.refetch(); if (activity.isError) void activity.refetch(); }}>
            読み直す
          </Button>
        </div>
      ) : null}
      {body}
      <Sheets m={m} list={data} personas={personas ?? []} daemon={plist?.daemon} wide={wide} />
      {split.sheet}
    </div>
  );
}

/**
 * カードの「担当を増やす」のシート。開いたリポジトリは閉じても覚え（閉じる動きの間もシートを置く）、書きかけはメインごと（替わったら空にする）。
 * 閉じたら、押したカードの「担当を増やす」に戻る。
 */
function useSplit(list: PersonaList | undefined) {
  const [at, setAt] = useState<{ repo: string; open: boolean } | null>(null);
  const [draft, setDraft] = useState<SplitDraft>(EMPTY_DRAFT);
  const persona = usePersonaRun();
  const personas = list?.personas ?? [];
  const main = at ? (personas.find((p) => p.repo === at.repo && !p.role) ?? null) : null;
  const isOpen = !!at?.open && !!main;
  const mainId = main?.id ?? null;
  useEffect(() => {
    if (isOpen && mainId && draft.main !== mainId) setDraft({ ...EMPTY_DRAFT, main: mainId });
  }, [isOpen, mainId, draft.main]);
  const open = (repo: string) => setAt({ repo, open: true });
  const close = () => {
    const repo = at?.repo;
    setAt((a) => (a ? { ...a, open: false } : a));
    if (repo) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid=repo-card][data-repo="${CSS.escape(repo)}"] [data-testid=repo-split]`)?.focus({ preventScroll: true }));
  };
  // シートはメインごとに作り直し、別のメインの書きかけは渡さない（別のカードで開いたときに、前に打った名前を 1 コマも出さない）
  const sheet = main ? (
    <SplitSheet
      key={main.id}
      isOpen={isOpen}
      onClose={close}
      onReopen={() => open(main.repo)}
      main={main}
      personas={personas}
      waits={splitsOf(list?.daemon?.splits, personas, main.repo)}
      groups={list?.daemon?.groups}
      draft={draft.main === main.id ? draft : { ...EMPTY_DRAFT, main: main.id }}
      setDraft={setDraft}
      run={persona.run}
      busy={persona.busy}
    />
  ) : null;
  return { open, sheet };
}

const failText = (e: unknown) => settingsFailed(e, "一覧の読み込み");

type CardProps = {
  r: RepoItem;
  m: RepoSheets;
  people: Persona[];
  daemon: Daemon | undefined;
  activity: Record<string, Activity> | null;
  failed: boolean;
  act: ReturnType<typeof usePersonaAct>;
  sending: ReturnType<typeof useMergeSending>;
  /** 担当を増やすシートを開く。メインがいない（ローカルにない、まだ一覧に届いていない）なら null で、「担当を増やす」を押せない形で出す。 */
  onSplit: (() => void) | null;
};

/**
 * カード 1 枚。上の段にリポジトリと、イシューと担当の画面へのリンク（ローカルになければ開ける画面がないので出さない）。真ん中に 1 人 1 行で、緊急停止中はその上に帯を出す。
 * 下の段に「緊急停止」「担当を増やす」「設定」を並べる。緊急停止はオンラインの人格がいて、停止中でないときだけ、設定はどのカードでも押せる。
 */
function Card({ r, m, people, daemon, activity, failed, act, sending, onSplit }: CardProps) {
  const title = repoTitle(r);
  const link = (view: "issues" | "members", icon: ReactNode, text: string) => (
    <Link className={styles.link} href={urlOf(r.name, view)} aria-label={`${title} の${text}`} data-testid={`repo-${view}`}>
      <span aria-hidden="true">{icon}</span>
      {text}
    </Link>
  );
  return (
    <li className={styles.card} data-testid="repo-card" data-repo={r.name}>
      <div className={styles.top}>
        <span className={styles.em} aria-hidden="true">{emojiOf(r)}</span>
        <div className={styles.id}>
          <div className={styles.name}>
            <h2 title={title}>{title}</h2>
          </div>
          <p className={styles.meta} title={r.repo}>
            <TagIcon tag="github" />
            <span>{r.repo}</span>
          </p>
          <p className={styles.meta} title={r.path}>
            <FolderIcon />
            <span>{r.path}</span>
          </p>
        </div>
        {r.present ? (
          <div className={styles.links}>
            {link("issues", <IssueIcon />, "イシュー")}
            {link("members", <MembersIcon />, "担当")}
          </div>
        ) : null}
      </div>
      <StopBand daemon={daemon} repo={r.name} title={title} inset />
      <ul className={styles.people}>
        {r.present && people.length ? people.map((p) => <Row key={p.id} p={p} act={act} activity={activity} failed={failed} sending={sending} />) : <Absent r={r} m={m} title={title} />}
      </ul>
      <div className={styles.foot}>
        <AriaButton className={styles.footBtn} aria-label={`${title} を緊急停止`} aria-haspopup="dialog" data-testid="repo-stop" isDisabled={!r.present || !people.some(isOn) || isStopped(daemon, r.name) || m.stopping.includes(r.name)} onPress={() => m.openStop(r.name)}>
          <StopIcon />
          <span aria-hidden="true">緊急停止</span>
        </AriaButton>
        <AriaButton className={styles.footBtn} aria-label={`${title} に担当を増やす`} aria-haspopup="dialog" data-testid="repo-split" isDisabled={!onSplit} onPress={onSplit ?? undefined}>
          <PlusIcon />
          <span aria-hidden="true">担当を増やす</span>
        </AriaButton>
        <AriaButton className={styles.footBtn} aria-label={`${title} の設定`} aria-haspopup="dialog" data-testid="repo-edit" onPress={() => m.openEdit(r.name)}>
          <GearIcon />
          <span aria-hidden="true">設定</span>
        </AriaButton>
      </div>
    </li>
  );
}

/** 人格のいないリポジトリの行。ローカルになければ「クローン」を、クローンもできないときは理由を出す。追加やクローンの直後で、メインがまだ一覧に届いていなければ名前だけ。 */
function Absent({ r, m, title }: { r: RepoItem; m: RepoSheets; title: string }) {
  const main = <span className={styles.n}>メイン</span>;
  if (r.present)
    return (
      <li className={`${styles.row} ${styles.off}`} data-testid="repo-person">
        <div className={styles.who}>
          <div className={styles.l1}>{main}</div>
          <div className={styles.l2} />
        </div>
      </li>
    );
  const cloning = m.cloning.includes(r.name);
  return (
    <li className={`${styles.row} ${styles.off}`} data-testid="repo-person">
      <div className={styles.who}>
        <div className={styles.l1}>{main}</div>
        <div className={[styles.l2, styles.miss, r.blocked && styles.blocked].filter(Boolean).join(" ")}>{r.blocked ? `ローカルにありません。保存先に${r.blocked}` : "ローカルにありません"}</div>
      </div>
      {r.blocked ? null : (
        <Button small className={styles.clone} aria-label={`${title} をクローン`} data-testid="repo-clone" isPending={cloning} onPress={() => void m.clone(r.name)}>
          {cloning ? (
            <>
              <Spin />
              クローンしています
            </>
          ) : (
            "クローン"
          )}
        </Button>
      )}
    </li>
  );
}

/** 人格 1 人の行。1 行目に名前、エラー、マージ権の鍵、対応中の番号、返事待ち。2 行目に直近の記録。右に記録の時刻とスイッチ。高さは、どの状態でも同じ。 */
function Row({ p, act, activity, failed, sending }: { p: Persona; act: CardProps["act"]; activity: Record<string, Activity> | null; failed: boolean; sending: CardProps["sending"] }) {
  const a = activity?.[p.id] ?? null;
  const merge = normMerge(sending[p.id] ?? p.merge);
  const mode = MERGE_LABEL[merge.mode];
  const working = workingOf(p, a);
  const last = a?.last ?? null;
  const text = last ? last.text : activity ? "記録はまだありません" : failed ? "記録を読み込めませんでした" : "";
  const locked = act.isLocked(p);
  return (
    <li className={isOn(p) ? styles.row : `${styles.row} ${styles.off}`} data-testid="repo-person" data-id={p.id}>
      <div className={styles.who}>
        <div className={styles.l1}>
          <span className={styles.n} title={label(p)}>
            {label(p)}
            <span className={styles.vhide}>{`（${STATE_LABEL[p.state] || p.state}）`}</span>
          </span>
          {p.state === "error" ? (
            <span className={styles.bad} aria-hidden="true">
              エラー
            </span>
          ) : null}
          {merge.mode === "none" ? null : (
            <span className={styles.key} role="img" aria-label={`マージ権 ${mode}`} title={`マージ権 ${mode}`}>
              <KeyIcon />
            </span>
          )}
          {working.all ? (
            <span className={styles.work} title={`対応中 ${working.all}`}>
              <span className={styles.flag} role="img" aria-label="対応中">
                <WorkingIcon />
              </span>
              <span data-testid="repo-working">{working.shown}</span>
            </span>
          ) : null}
          {p.awaiting_reply ? (
            <span className={styles.wait}>
              <span aria-hidden="true">
                <BellIcon />
              </span>
              返事待ち
            </span>
          ) : null}
        </div>
        <div className={styles.l2} title={text || undefined}>
          {text}
        </div>
      </div>
      {last ? <span className={styles.time}>{rel(last.at)}</span> : null}
      <Switch tone="ok" aria-label={fullName(p)} isSelected={act.isOnNow(p)} isReadOnly={locked} className={locked ? styles.busy : undefined} onChange={() => act.flip(p)} />
    </li>
  );
}

/** 追加・スキャン・設定のシートと、「ひと眠り（全員）」の確かめ。1 列の幅では下からのシート、ペインを並べる幅では真ん中のダイアログ。 */
function Sheets({ m, list, personas, daemon, wide }: { m: RepoSheets; list: RepoList | null; personas: Persona[]; daemon: Daemon | undefined; wide: boolean }) {
  const sheet = m.sheet;
  const rowOf = (kind: "edit" | "stop") => (sheet?.kind === kind ? (list?.repos.find((r) => r.name === sheet.name) ?? null) : null);
  const editRow = rowOf("edit"), stopRow = rowOf("stop");
  const lost = (sheet?.kind === "edit" && !editRow) || (sheet?.kind === "stop" && !stopRow);
  const kind = lost ? null : (sheet?.kind ?? null);
  // 設定か緊急停止の確かめを開いているリポジトリが一覧から消えたら（ほかのコンソールで外したなど）、シートと下書きも閉じる
  const gone = lost && list !== null;
  useEffect(() => {
    if (gone) m.close();
  }, [gone, m]);
  // 緊急停止の確かめは、1 列の幅でも真ん中に出す
  const shape = wide || kind === "stop" ? "dialog" : "sheet";
  const locked = kind === "scan" && m.scanAdding;
  // 追加・スキャン・設定の見出しは、フォームの中に置く（確かめの見出しより小さく、フォームの間で並べる）
  let title: ReactNode = null, content: ReactNode = null;
  if (kind === "add") content = <AddForm m={m} />;
  else if (kind === "scan") content = <ScanForm m={m} />;
  else if (kind === "edit" && editRow) content = <EditForm m={m} r={editRow} list={list} />;
  else if (kind === "napAll") {
    title = "全員にひと眠りを頼みますか";
    content = <NapAll m={m} personas={personas} />;
  } else if (sheet?.kind === "stop" && stopRow) {
    title = `${emojiOf(stopRow)} ${repoTitle(stopRow)} を緊急停止しますか`;
    content = <StopAsk m={m} name={stopRow.name} online={membersOf(personas, stopRow.name).filter(isOn).length} stopped={isStopped(daemon, stopRow.name)} />;
  }
  return (
    <Dialog isOpen={kind !== null} onOpenChange={(open) => !open && m.close()} shape={shape} title={title} isLocked={locked} ask={kind === "napAll" || kind === "stop"}>
      <div data-testid={kind ? `repo-sheet-${kind}` : undefined} style={{ display: "contents" }}>
        {content}
      </div>
    </Dialog>
  );
}

const submit = (f: () => void) => (e: FormEvent) => {
  e.preventDefault();
  f();
};

/** リポジトリの設定。絵文字と表示名、プロファイル、マージを許すブランチ、対象外フォルダ。 */
function EditForm({ m, r, list }: { m: RepoSheets; r: RepoItem; list: RepoList | null }) {
  const d = m.draft ?? draftOf(r);
  const excluded = d.excludedDirs ?? (r.excluded_dirs ?? []).join("\n");
  const busy = m.saving;
  const lines = (t: string) => Math.max(1, t.split("\n").length);
  return (
    <form className={styles.form} onSubmit={submit(() => void m.save())} noValidate>
      <Heading slot="title" className={`${styles.h} ${styles.title}`}>
        <span className={styles.em} aria-hidden="true">{emojiOf(r)}</span>
        <span>{`${repoTitle(r)} の設定`}</span>
      </Heading>
      <div className={styles.fields}>
        <TextField label="絵文字" className={styles.emoji} placeholder="💻" value={d.emoji} onChange={(v) => m.setDraft({ emoji: v })} isDisabled={busy} autoComplete="off" />
        <TextField label="表示名" placeholder={`${baseOf(r.path)}（空なら保存先の名前）`} value={d.display_name} onChange={(v) => m.setDraft({ display_name: v })} isDisabled={busy} autoComplete="off" />
      </div>
      <div className={styles.field}>
        <span>プロファイル</span>
        <Seg label="プロファイル" className={styles.groups} selected={d.group ?? ""} onSelect={(g) => m.setDraft({ group: g || null })} isDisabled={busy}>
          {groupsOf(list, r).map((g) => (
            <SegItem key={g ?? ""} id={g ?? ""}>
              {g ?? "既定"}
            </SegItem>
          ))}
        </Seg>
      </div>
      <TextField label="マージを許すブランチ" multiline rows={lines(d.branches)} placeholder="空ならすべてのブランチ" value={d.branches} onChange={(v) => m.setDraft({ branches: v })} isDisabled={busy} autoComplete="off" spellCheck="false" />
      <TextField label="PR の対象外フォルダ" multiline rows={lines(excluded)} placeholder="空なら test と tests" value={excluded} onChange={(v) => m.setDraft({ excludedDirs: v })} isDisabled={busy} autoComplete="off" spellCheck="false" />
      {m.editErr ? (
        <p className={`${styles.bad} ${styles.msg}`} role="alert">
          {m.editErr}
        </p>
      ) : null}
      <DialogActions>
        <Button onPress={() => m.close()}>キャンセル</Button>
        <Button tone="fill" type="submit" isPending={busy} className={styles.sending} data-testid="repo-save">
          {busy ? "保存しています…" : "保存"}
        </Button>
      </DialogActions>
    </form>
  );
}

/** リポジトリの追加。GitHub のリポジトリと保存先。保存先はリポジトリ名から先に入れる。 */
function AddForm({ m }: { m: RepoSheets }) {
  const a = m.add, busy = m.addBusy;
  return (
    <form className={styles.form} onSubmit={submit(() => void m.submitAdd())} noValidate>
      <Heading slot="title" className={styles.h}>
        リポジトリを追加
      </Heading>
      <TextField label="GitHub のリポジトリ" className={styles.mono} placeholder="owner/repo" value={a.repo} onChange={(v) => m.addInput("repo", v)} isReadOnly={busy} autoComplete="off" spellCheck="false" data-testid="repo-add-repo" />
      <TextField label="保存先" className={styles.mono} placeholder="~/projects/<名前>" value={a.dir} onChange={(v) => m.addInput("dir", v)} isReadOnly={busy} autoComplete="off" spellCheck="false" data-testid="repo-add-dir" />
      {busy ? (
        <p className={`${styles.note} ${styles.busyNote}`} role="status">
          <Spin />
          クローンしています（10 分まで待ちます）
        </p>
      ) : (
        <p className={styles.note}>なければクローンします</p>
      )}
      {m.addErr ? (
        <p className={`${styles.bad} ${styles.msg}`} role="alert">
          {m.addErr}
        </p>
      ) : null}
      <DialogActions>
        {busy ? null : <Button onPress={() => m.close()}>キャンセル</Button>}
        <Button tone="fill" type="submit" isPending={busy} className={styles.sending} data-testid="repo-add-submit">
          {busy ? "追加しています…" : "追加"}
        </Button>
      </DialogActions>
    </form>
  );
}

/** スキャン。探す場所と「探す」、見つかったもの。追加できるものは初めからチェックを入れ、重なったものと GitHub のリポジトリでないものは押せない形で薄く、理由を添える。 */
function ScanForm({ m }: { m: RepoSheets }) {
  const s = m.scan, busy = m.scanBusy, adding = m.scanAdding;
  const items = s ? scanItems(s) : [];
  const n = s ? s.candidates.filter((c) => m.picked.includes(c.path)).length : 0;
  let result: ReactNode = null;
  if (busy)
    result = (
      <p className={`${styles.note} ${styles.busyNote}`} role="status">
        <Spin />
        探しています…
      </p>
    );
  else if (s)
    result = items.length ? (
      <>
        <p className={styles.count}>{`見つかった（${items.length}）`}</p>
        <ul className={styles.scan} data-testid="repo-scan-list">
          {items.map((it) => (
            <li key={it.key} className={it.ok ? undefined : styles.offItem}>
              <label className={styles.pick}>
                <input type="checkbox" checked={it.ok && m.picked.includes(it.key)} disabled={!it.ok || adding} onChange={(e) => m.pick(it.key, e.currentTarget.checked)} />
                <span className={styles.em} aria-hidden="true">💻</span>
                <span className={styles.body}>
                  <span className={styles.nm}>{it.name}</span>
                  <span className={styles.sub}>{it.meta}</span>
                  {it.why ? <span className={styles.why}>{it.why}</span> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </>
    ) : (
      <p className={styles.none}>追加できるリポジトリは見つかりませんでした。</p>
    );
  const done = m.scanDone;
  return (
    <form className={styles.form} onSubmit={submit(() => void m.runScan())} noValidate>
      <Heading slot="title" className={styles.h}>
        スキャン
      </Heading>
      <div className={styles.field}>
        <span id="repoScanLabel">探す場所（3 階層まで）</span>
        <div className={styles.scanRow}>
          <TextField aria-labelledby="repoScanLabel" className={styles.mono} value={m.scanDir} onChange={m.setScanDir} isReadOnly={adding} autoComplete="off" spellCheck="false" data-testid="repo-scan-dir" />
          <Button type="submit" isPending={busy} isDisabled={adding} className={styles.sending} data-testid="repo-scan-go">
            探す
          </Button>
        </div>
      </div>
      {result}
      {m.scanErr ? (
        <p className={`${styles.bad} ${styles.msg}`} role="alert">
          {m.scanErr}
        </p>
      ) : null}
      {done ? (
        <div className={styles.done} role="status" data-testid="repo-scan-done">
          {done.added.length ? <p>{`${done.added.length} 件追加しました: ${done.added.join("、")}`}</p> : null}
          {done.failed.length ? (
            <>
              <p className={styles.bad}>{`追加できなかったもの（${done.failed.length}）`}</p>
              <ul className={styles.fails}>
                {done.failed.map((f) => (
                  <li key={f.name}>
                    <span className={styles.nm}>{f.name}</span>: {f.why}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      <DialogActions>
        {adding ? null : (
          <Button onPress={() => m.close({ clear: !!done })} data-testid="repo-scan-close">
            {done ? "閉じる" : "キャンセル"}
          </Button>
        )}
        <Button tone="fill" isDisabled={!n || adding || busy} onPress={() => void m.addPicked()} data-testid="repo-scan-add">
          {adding ? "追加しています…" : `追加（${n}）`}
        </Button>
      </DialogActions>
    </form>
  );
}

/** 緊急停止の確かめ。online は止める人格の数、stopped は緊急停止中か。開いている間に 0 人になるか、ほかのコンソールで停止中になったら押せない。 */
function StopAsk({ m, name, online, stopped }: { m: RepoSheets; name: string; online: number; stopped: boolean }) {
  return (
    <>
      <DialogLead>{`オンラインの ${online} 人の作業を、裏で動かしているコマンドも含めて止めます。マージ権も外れます。`}</DialogLead>
      <DialogActions>
        <Button onPress={() => m.close()}>キャンセル</Button>
        <Button tone="danger" isDisabled={!online || stopped} onPress={() => void m.stop(name)} data-testid="repo-stop-go">
          緊急停止
        </Button>
      </DialogActions>
    </>
  );
}

/** 「ひと眠り（全員）」の確かめ。今すぐ頼む数と、次にオンになったときに頼む数（0 人の行は出さない）。 */
function NapAll({ m, personas }: { m: RepoSheets; personas: Persona[] }) {
  const lines = napAllLines(napAllCounts(personas));
  return (
    <>
      {lines.length ? (
        <ul className={styles.lines}>
          {lines.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      ) : (
        <p className={styles.none}>ひと眠りを頼める人格はいません</p>
      )}
      <DialogActions>
        <Button onPress={() => m.close()}>キャンセル</Button>
        <Button tone="fill" isPending={m.napBusy} isDisabled={!lines.length} className={styles.sending} onPress={() => void m.napAll()} data-testid="nap-all-go">
          ひと眠りを頼む
        </Button>
      </DialogActions>
    </>
  );
}
