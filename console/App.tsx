// コンソールの画面。外枠（Shell）の中に、アドレスで選んだ画面を置く。ホームは Home.tsx、イシューの画面は一覧（IssuesView）、リポジトリの画面は ReposView、通知の画面は InboxView、
// レポートの画面は ReportView を置き、設定の画面（history.ts の settings）を開いていれば、どの画面でも本文の代わりに AccountView・StoreView・MeetingView・FilterView を置く。ほかの画面の中身はまだ空で、見出しと中身を置くカードだけを出す（各画面の issue で中身を置く）。
// 「サインイン」の画面（?signin=<プロファイル>）を開いていれば、設定の画面より先に、本文の代わりに SigninView を置く。
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { type View, isAxis, placeOf, signinOf, urlOf, withSignin } from "./address.ts";
import { AccountView } from "./AccountView.tsx";
import { FilterView } from "./FilterView.tsx";
import { go, movesNow, pushOpen, replace, useEntry } from "./history.ts";
import { SigninView } from "./SigninView.tsx";
import { SUPPORT_REPO } from "./den.ts";
import { repoRows, supportOf, useInbox, usePersonas, usePort } from "./data.ts";
import { InboxView } from "./InboxView.tsx";
import { useNotify, useNotifyStart, useNotifySweep } from "./notify.ts";
import { Home, HomeTabs, TIMELINE } from "./Home.tsx";
import { IssueTabs, IssuesView, useIssues } from "./IssuesView.tsx";
import { MemberTabs, MembersView } from "./MembersView.tsx";
import { ReportView } from "./ReportView.tsx";
import { useLayout } from "./screen.ts";
import { Toasts, toast } from "./Toast.tsx";
import { useRepoSheets } from "./repos-data.ts";
import { ReposView } from "./ReposView.tsx";
import { REPO_AXIS, REPO_PIN, usePref } from "./prefs.ts";
import { clientBuild, reload } from "./page.ts";
import { Head, Pane, Shell } from "./Shell.tsx";
import { useDenStream } from "./live.ts";
import { RecordContext, RecordPane, useRecordState } from "./Record.tsx";
import { useBackup } from "./store-data.ts";
import { useKeys } from "./keys.ts";
import { StoreView } from "./StoreView.tsx";
import { useMeeting } from "./meeting-data.ts";
import { MeetingView } from "./MeetingView.tsx";
import { SupportProvider } from "./support-data.ts";
import { SupportDialog } from "./Support.tsx";

export { PortContext, usePort } from "./data.ts";

/** 画面の見出し。軸（イシューと担当）は、リポジトリの名前を出す。 */
const TITLES: Record<View, string> = { home: "ホーム", inbox: "通知", repos: "リポジトリ", issues: "イシュー", members: "担当", report: "レポート" };

/** 画面。表示するリポジトリと表示は、アドレスから読む（address.ts）。 */
export function App() {
  const port = usePort();
  const client = useQueryClient();
  const entry = useEntry();
  const [axis, setAxis] = usePref(REPO_AXIS);
  const [pin, setPin] = usePref(REPO_PIN);
  // 表示は、アドレスか軸が替わったときだけ作り直す（記録の詳細とイシューの画面の memo を、描き直すたびに外さない）
  const place = useMemo(() => {
    const at = new URL(entry.href, location.origin);
    return placeOf(at.pathname, at.search, axis);
  }, [entry.href, axis]);
  // ホームのほかは、表示するリポジトリの変化も読む（通知・リポジトリ・レポートの画面でもリポジトリのまま）
  const stream = useDenStream(port, client, place.view === "home" ? null : place.repo);
  const personas = usePersonas();
  const list = personas.data;
  const inbox = useInbox(list);
  // 答え済み・取り下げの質問のブラウザ通知は、通知の画面の並びを読むたびに閉じる（どの画面にいても）
  useNotifySweep(inbox.all, inbox.read, inbox.at);
  // 「通知の設定」。画面を替えたら閉じる
  const notify = useNotify(toast);
  const placeNow = useRef(place);
  placeNow.current = place;
  // ブラウザ通知を押して開いた（?inbox の印）か、開いているコンソールに service worker が知らせたら、通知の画面を開く。印は外す（履歴に積まない）
  // アカウントの通知は、通知の画面の代わりに、今の画面の上に「サインイン」の画面を重ねる
  useNotifyStart((plain, url) => {
    const profile = url ? signinOf(new URL(url, location.origin).search) : null;
    if (profile !== null) {
      if (signinOf(location.search) !== profile) pushOpen(withSignin(location.pathname + location.search, profile));
      return;
    }
    const at = placeNow.current;
    const to = urlOf(at.repo, "inbox");
    if (plain) replace(to);
    else if (at.view !== "inbox") go(to);
  }, stream.link === "open");
  const repos = list ? repoRows(list.personas) : null;
  const axisRepo = (place.repo !== SUPPORT_REPO ? place.repo : null) ?? repos?.[0]?.repo ?? null;

  // 最後に見た軸を覚える。書くのは表示が替わったときだけにし、ほかのタブが書き換えた軸（storage）を見て書き戻さない
  // （2 つのタブで違う軸を開いていると、互いに書き換え続けるため）
  const axisNow = useRef(axis);
  axisNow.current = axis;
  useEffect(() => {
    if (isAxis(place.view) && place.view !== axisNow.current) setAxis(place.view);
  }, [place.view, setAxis]);
  // リポジトリを選ばずに軸を開いたら（/?view=issues）、一覧が届いてから先頭のリポジトリを出す（履歴には積まない）。
  // 開いている設定の画面（項目に載せた settings）は、置き換えた項目にもそのまま残る
  const first = repos?.[0]?.repo ?? null;
  useEffect(() => {
    if (place.repo === null && isAxis(place.view) && first !== null) replace(urlOf(first, place.view));
  }, [place.repo, place.view, first]);
  // den のコンソールのバージョンが替わったら読み直す
  const build = list?.daemon?.build;
  useEffect(() => reload.checkBuild(build, clientBuild()), [build]);

  const [tab, setTab] = useState(TIMELINE);
  // 担当の画面の、1 列で選んでいる列と、担当を増やすシート
  const [sheet, setSheet] = useState(false);
  const [memberOn, setMemberOn] = useState<string | null>(null);
  // 画面かリポジトリを替えたら、どちらも戻す（ほかのリポジトリでシートを開いたまま出さない）。描く前に戻す
  const membersAt = `${place.view} ${place.repo}`;
  const [membersWas, setMembersWas] = useState(membersAt);
  if (membersWas !== membersAt) {
    setMembersWas(membersAt);
    setMemberOn(null);
    setSheet(false);
    if (notify.open) notify.hide();
  }
  const want = new URL(entry.href, location.origin).searchParams.get("member");
  // 頼んだ列に寄せ直す印。頼んだ列（member の引数）と、go で移った回数から作る。1 回の移動につき 1 度だけ当てる（☰ のドロワー・記録の詳細の開け閉め、ほかの引数の変化では替えない）
  const wantAt = `${want ?? ""} ${movesNow()}`;
  const main = place.repo !== null ? repos?.find((r) => r.repo === place.repo)?.main : undefined;
  const title = isAxis(place.view)
    ? main
      ? <><span aria-hidden="true">{main.emoji}</span>{main.display_name}</>
      : list && place.repo !== null ? `${place.repo} が見つかりません` : place.repo ?? TITLES[place.view]
    : TITLES[place.view];
  const layout = useLayout();
  const issues = useIssues(place.view === "issues" ? place.repo : null, new URL(entry.href, location.origin).search, !layout.wide);
  // 押した記録の詳細。1 列では全面に出すので、下のタブのバーを出さない
  const record = useRecordState(place, list, layout);
  // リポジトリの画面の下書きと押した操作。画面を閉じても残し、追加は閉じた後も続ける
  // 設定の画面を開いている間も、リポジトリのシートは閉じた扱いにしない（打ちかけの下書きを残す）
  const repoSheets = useRepoSheets(place.view === "repos", toast);
  // 設定の画面（本文の代わりに開く）。様子は画面を閉じても残し、ON/OFF と容量は閉じた後も送り続ける
  const settings = entry.settings;
  // 「サインイン」の画面（?signin=<プロファイル>）。開いていれば、設定の画面と同じく本文の代わりに置く
  const signin = signinOf(new URL(entry.href, location.origin).search);
  const backup = useBackup(settings === "store", toast);
  const meeting = useMeeting(settings === "meeting", toast);
  // サポートの開き方（レールの「サポート」のダイアログと、保存とバックアップの画面の右上のボタン）。様子は SupportProvider が持つ（App を描き直さない）
  const support = list ? supportOf(list.personas) : null;
  // キーボードショートカット（keys.ts）。「外から」のシートは、1 列でイシューの列を上に出している間と、設定の画面を開いている間は Esc で閉じない（見えていない）
  const extSeen = issues.extShown && !settings && !(issues.one && issues.place.issue !== null);
  useKeys({ place, axisRepo, repos, settings: !!settings, ext: place.view === "issues" && issues.place.ext, closeExt: extSeen ? issues.closeExt : null });
  return (
    <SupportProvider support={support} linked={stream.link === "open"} listAt={personas.dataUpdatedAt} onToast={toast}>
    <RecordContext.Provider value={record.ctl}>
    <div data-testid="console" data-link={stream.link} style={{ display: "contents" }}>
      <Shell
        place={place}
        axis={axis}
        axisRepo={axisRepo}
        repos={repos}
        support={support}
        inbox={inbox.items.length}
        server={list?.daemon?.build ?? null}
        client={clientBuild()}
        pin={pin}
        setPin={setPin}
        down={stream.down}
        updatedAt={personas.dataUpdatedAt || null}
        retry={stream.retry}
        onReload={reload.reloadNow}
        tabs={
          record.shape === "full" || settings || signin !== null ? undefined : place.view === "home" ? (
            <HomeTabs list={list} tab={tab} setTab={setTab} />
          ) : place.view === "issues" ? (
            <IssueTabs m={issues} />
          ) : place.view === "members" && main ? (
            <MemberTabs list={list} repo={main.repo} memberOn={memberOn} setMemberOn={setMemberOn} onAdd={() => setSheet(true)} />
          ) : undefined
        }
      >
        {signin !== null ? (
          <SigninView key={signin} profile={signin} onToast={toast} />
        ) : settings === "account" ? (
          <AccountView onLogout={() => port.logout().catch(() => {})} />
        ) : settings === "store" ? (
          <StoreView m={backup} />
        ) : settings === "meeting" ? (
          <MeetingView m={meeting} personas={list?.personas ?? null} />
        ) : settings ? (
          <FilterView page={settings} />
        ) : place.view === "home" ? (
          <Home list={list} linked={stream.link === "open"} tab={tab} setTab={setTab} />
        ) : place.view === "issues" && place.repo !== null ? (
          <IssuesView m={issues} title={title} />
        ) : place.view === "members" && main ? (
          <MembersView list={list} linked={stream.link === "open"} repo={main.repo} memberOn={memberOn} setMemberOn={setMemberOn} want={want} wantAt={wantAt} sheet={sheet} setSheet={setSheet} />
        ) : place.view === "repos" ? (
          <ReposView m={repoSheets} list={list} />
        ) : place.view === "inbox" ? (
          <InboxView list={list} inbox={inbox} linked={stream.link === "open"} notify={notify} />
        ) : place.view === "report" ? (
          <ReportView repo={place.repo} />
        ) : (
          <>
            <Head title={title} />
            <Pane label={TITLES[place.view]} shape={place.view === "issues" ? "split" : "full"} />
          </>
        )}
        {settings || signin !== null ? null : <RecordPane {...record} list={list} />}
      </Shell>
      <SupportDialog />
      <Toasts />
    </div>
    </RecordContext.Provider>
    </SupportProvider>
  );
}

