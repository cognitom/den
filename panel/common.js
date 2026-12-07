// コンソールのモジュールが共通に使う、定数、表示する人格、状態の受け口、小さな関数。各モジュールが import して使う。
import { html } from 'lit-html';
import { clockOf, daysAgo } from './zoom.js';

export const MIN = 60e3, H = 60 * MIN, D = 24 * H;
export const STATE_LABEL = { online: 'オンライン', error: 'エラー', offline: 'オフライン', starting: '起動中' };
/**
 * 人格の状態ごとの操作。ツール（act）と、字のボタンの字（label。ヘッダーのバーの人格のメニュー）と、
 * ドロワーの電源のボタンの読み上げ名（power）。接続中の人格には操作がない。エラーの人格も turn_on で戻す。
 */
export const STATE_ACT = {
  online: { act: 'turn_off', label: 'オフにする', power: 'オフにする' },
  offline: { act: 'turn_on', label: 'オンにする', power: 'オンにする' },
  error: { act: 'turn_on', label: 'オンにする', power: 'オンにする' },
};
export const FILTERS = [
  { key: 'all', label: 'すべて' }, { key: 'error', label: 'エラー' },
  { key: 'online', label: 'オンライン' }, { key: 'offline', label: 'オフライン' },
];
export const ANY_GROUP = '*'; // グループの名前は [a-z0-9-]+ なので、ほかと重ならない
// 最近の記録のタグでの絞り込み。並びはアイコンとメニューの順。「すべて」は 11 個全部（絞り込まない）、「重要」は den・github・important・alert・danger。
// talk は会話の吹き出しを出すかを決める。メニューの一番下の question（質問のカード）は、いつも出すのでタグに入れない
export const TAGS = ['important', 'alert', 'danger', 'den', 'github', 'web', 'tool', 'talk', 'claude', 'docker', 'shell'];
export const MAIN_TAGS = ['den', 'github', 'important', 'alert', 'danger'];
/*
 * 本文のペインは、ログと詳細（log・detail）、イシューとイシューの詳細（issues・issue）の 2 組。state.tab はそのどれか。
 * 1 列では state.tab のペインを 1 つ見せ、下のタブは「ログ」「イシュー」の 2 つ（詳細とイシューの詳細は、行を押すとその場で替わる）。
 * 2 列では、選んだ組（pairOf）の 2 つを並べる。3 列では、選んだ組の 2 つと、残りの組の一覧（ログかイシュー）を並べる。4 列では 4 つとも並べる。
 */
export const VIEWS = ['log', 'detail', 'issues', 'issue'];
// 下のタブ（1 列）と、2 列・3 列のヘッダーのバーの切り替え。初めは「ログ」
export const TABS = [{ key: 'log', label: 'ログ' }, { key: 'issues', label: 'イシュー' }];
/** ペインの組。「ログ」（ログと詳細）か「イシュー」（イシューとイシューの詳細）。 */
export const pairOf = tab => (tab === 'issues' || tab === 'issue' ? 'issues' : 'log');
/** 列の数 cols とペイン tab で並べるペイン（左から）。 */
export function facesOf(cols, tab) {
  if (cols <= 1) return [tab];
  const log = pairOf(tab) === 'log';
  if (cols === 2) return log ? ['log', 'detail'] : ['issues', 'issue'];
  if (cols === 3) return log ? ['log', 'detail', 'issues'] : ['log', 'issues', 'issue'];
  return ['log', 'detail', 'issues', 'issue'];
}
/** 今並べているペイン。 */
export const faces = () => facesOf(state.cols, state.tab);
/** ログの流れを出しているか。 */
export const logShown = () => faces().includes('log');
/** 詳細のペインを出しているか。3 列で列にない詳細を、右からのドロワー（state.side）に出しているときも。 */
export const detailShown = () => faces().includes('detail') || state.side === 'detail';
/** イシューの詳細のペインを出しているか。右からのドロワーに出しているときも。 */
export const issueShown = () => faces().includes('issue') || state.side === 'issue';
/** 本文を列に並べて描いているか（人格を表示していないとき、読み込み中などは、幅が広くても列を描かない）。 */
export const colsShown = () => !!document.querySelector('#view .wcols');
export const KEEP_LABEL = '自動復帰の対象（止まると自動でオンにします）';

/**
 * コンソールが表示する人格の id。初めはページが window.DEN_SCOPE に入れた人格の id。担当の id は `<短縮名>--<乱数>`。
 * コンソールは、表示する人格をコンソールの中で差し替える（panel.js の switchTo だけが setScope を呼ぶ）。
 * 各モジュールは import した名前を使うときに読む（ES のモジュールの名前は今の値を指す）。
 */
/** 人格の id のリポジトリの短縮名。 */
export const repoOf = id => id ? id.split('--')[0] : null;
export let scopedTo = window.DEN_SCOPE || null;
export let scopeRepo = repoOf(scopedTo);
export function setScope(id) {
  scopedTo = id;
  scopeRepo = repoOf(id);
}
/** コンソールのページが window.DEN_WEB に入れる値（src/site-page.ts の panelScript）。コンソールのパスの頭（page）。 */
export const webPage = window.DEN_WEB;

/* ---------- 状態 ----------
   状態は panel.js が作り（store.js）、useStore でここに渡す。各モジュールは state と set を import して読み書きする。
   useStore の前に読むか呼ぶと投げる（起動の順だけに頼らず、黙って null を読ませない）。 */
const early = what => () => { throw new Error(`useStore の前に ${what} を使いました`); };
export let state = new Proxy({}, { get: early('state'), set: early('state'), has: early('state'), ownKeys: early('state') });
export let set = early('set');
export function useStore(store) {
  ({ state, set } = store);
}

/* ---------- 描いた後の処理 ----------
   描き終わったあとに 1 回だけ呼ぶ処理を受ける。担当の名前のフィールドへのフォーカスと、送れない理由の出し直しに使う。
   コンソールがフォーカスを移す先は、担当の名前のフィールドと、担当を増やすシートの開け閉め（開くと名前のフィールド、閉じるとヘッダーのバーの人格のメニューのボタン）だけ
   （コンソールはタッチで操作し、タップでもフォーカスの枠が出ることがあるため）。 */
const afterRender = [];
export function afterNextRender(fn) {
  afterRender.push(fn);
  set({});
}
/** 描き直しの初めに、受けた処理を取り出す（描き終わったら呼ぶ）。 */
export const takeAfterRender = () => afterRender.splice(0);
/** 次に描き終わったら、担当の名前のフィールドにフォーカスする。 */
export const focusSplitName = () => afterNextRender(() => {
  const el = $('splitName');
  if (el) el.focus();
});

/* ---------- 小さな関数 ---------- */
export const $ = id => document.getElementById(id);
/**
 * 設定の画面（リポジトリの画面・保存とバックアップの画面）で、ツールの失敗を出す文。what は「保存」「バックアップ」など、「〜に失敗しました」「〜の結果を」に続く語。
 * den が断った理由（tool_error。HTTP サーバーでは 4xx のボディ）だけをそのまま出す。届かない・レスポンスを読めない（server_unavailable・upstream_error）は、
 * ボディに文があっても den のものとは限らない（プロキシのボディなど）ので、den に届くかを確かめるよう出す。
 */
export function settingsFail(error, what) {
  switch (error && error.code) {
    case 'needs_reauth': return 'ログインが切れました。ログインし直してください';
    case 'server_unavailable':
    case 'upstream_error': return `${what}の結果を確かめられませんでした。den に届くかを確かめてください`;
    default: return (error && error.message) || `${what}に失敗しました`;
  }
}
/**
 * 打った GitHub のリポジトリを owner/repo にそろえる。https・ssh の URL（git@github.com:owner/repo.git、ssh://git@github.com/…）、
 * /tree/… などの後ろ、クエリ、末尾の .git を外す。owner/repo の形にならなければ、空白を除いたまま返す。
 */
export const normRepo = v => {
  const rest = v.trim().replace(/^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i, '');
  const parts = rest.split(/[?#]/)[0].split('/').filter(Boolean);
  return parts.length >= 2 ? `${parts[0]}/${parts[1].replace(/\.git$/i, '')}` : rest;
};
/** GitHub の owner と repo に使える字（den の設定のバックアップ先をつなぐときの形。src/canon.ts）。 */
const GITHUB_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
/**
 * 打った値が GitHub のリポジトリなら owner/repo を返し、そうでなければ null。owner/repo か GitHub の URL（https・ssh）だけを受け、
 * ほかのホストの URL（https://gitlab.com/…、git@gitlab.com:…）や崩れた値は受けない。
 */
export const githubRepo = v => {
  const s = v.trim();
  const onGitHub = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i.test(s);
  // GitHub でなければ、ホストや利用者の付かない owner/repo だけ
  if (!onGitHub && (/[:@\s]/.test(s) || s.replace(/\/+$/, '').split('/').length !== 2)) return null;
  const repo = normRepo(s);
  return GITHUB_NAME.test(repo) ? repo : null;
};
/**
 * 何度も読み直すものの、最後の読み込みだけを使うマーク。返す関数を読み始めに呼ぶと、「まだ最後の読み込みか」を返す関数をくれる
 * （設定の画面の一覧・バックアップの様子。後から始めた読み込みが先に終わっても、前の結果で上書きしない）。
 */
export function latestOnly() {
  let seq = 0;
  return () => {
    const mine = ++seq;
    return () => mine === seq;
  };
}
/** GitHub の owner/repo の形（設定の画面で、打った値を確かめる）。 */
export const FULL_NAME = /^[^/\s]+\/[^/\s]+$/;
export const isOn = p => p.state !== 'offline';
/** 「ひと眠り（全員）」の依頼を den が取っておいているオフラインの人格か（次にオンになったら頼む）。行の時刻の左に月のアイコンを出す。 */
export const napHeld = p => !!p.nap_held && p.state === 'offline';
/** 月のアイコンの読み上げ名と、ツールチップ。 */
export const NAP_HELD_LABEL = '次にオンになったらひと眠りを頼みます';
/** サポートのリポジトリの名前（src/support.ts の SUPPORT_ID）。ドロワーでは、リポジトリのまとまりに入れず、連絡係の上に 1 行で出す。 */
export const SUPPORT_REPO = '_support';
export const isSupport = p => p.repo === SUPPORT_REPO;
export const byId = id => state.personas.find(p => p.id === id);
/** 一覧が届くまでは、先に届いた詳細で表示と操作を受ける。届いた後は一覧を正とする。 */
export const shown = id => state.phase === 'loading' && state.detail && state.detail.id === id ? state.detail : byId(id);
export const label = p => p.role || 'メイン';
export const fullName = p => p.role ? `${p.display_name}/${p.role}` : p.display_name;
export const membersOf = repo => state.personas.filter(p => p.repo === repo).sort((a, b) => (a.role ? 1 : 0) - (b.role ? 1 : 0) || (b.last_active ?? 0) - (a.last_active ?? 0));
export const mainOf = repo => state.personas.find(p => p.repo === repo && !p.role);
export const isBusy = id => state.busy.has(id);
/** 担当を増やすフォームの下書きの初めの形。from は引き継ぎ元の人格の id で、なし（まっさらで始める）は null。 */
export const EMPTY_DRAFT = Object.freeze({ name: '', from: null });
/**
 * リポジトリの、日記を待っている増やし（list_personas の daemon.splits。{id, repo, name, group, from, from_name, asked_at}）。
 * 形の崩れた行と、もう一覧に出た担当（den が起こした後）は除く。
 */
export const splitsOf = repo => {
  const all = state.daemon && Array.isArray(state.daemon.splits) ? state.daemon.splits : [];
  return all.filter(w => w && typeof w.id === 'string' && typeof w.name === 'string' && w.repo === repo && !byId(w.id));
};
/** 絵文字のない、リポジトリを付けた名前の描く形。メインは「den」、担当は「den/デザイン」（スラッシュは --muted の .hsep。読み上げない）。読み上げは fullName。 */
export const fullNameHtml = p => p.role ? html`${p.display_name}<span class="hsep" aria-hidden="true">/</span>${p.role}` : p.display_name;
/**
 * ほかのリポジトリの人格の名前。メインの絵文字と、リポジトリを付けた名前（例: 🔧 dotfiles、🔧 dotfiles/テスト）。
 * 絵文字はメインのもの（メインが一覧になければその人格のもの）。引けなければ出さない。name は描く形、said は読み上げ用の文。
 */
export function otherRepoName(p) {
  const emoji = (mainOf(p.repo) || p).emoji || '';
  const said = emoji ? `${emoji} ${fullName(p)}` : fullName(p);
  const name = emoji ? html`${`${emoji} `}${fullNameHtml(p)}` : fullNameHtml(p);
  return { name, said };
}
/**
 * 人格の名前。メインは「<絵文字> <表示名>」（例: 🦊 den）、担当は「<メインの絵文字> / <担当名>」（例: 🦊 / デザイン）。
 * スラッシュは読み上げない。name は描く形、said は読み上げ用の文。
 */
export function personaName(p) {
  const main = mainOf(p.repo) || p;
  const said = p.role ? `${main.emoji} ${p.role}` : `${p.emoji} ${p.display_name}`;
  const name = p.role ? html`${`${main.emoji} `}<span class="hsep" aria-hidden="true">/</span>${` ${p.role}`}` : said;
  return { name, said };
}
/* グループ。null は既定のプロファイル（~/.claude）で、名前では出さない。絞り込みと選択肢では、null を空文字のキーで表す。 */
export const groups = () => (state.daemon && Array.isArray(state.daemon.groups) && state.daemon.groups.length ? state.daemon.groups : [null]);
export const gkey = g => g ?? '';
export const named = g => g !== null && g !== undefined;
/** 選択肢での名前。既定のプロファイルは「指定なし」。 */
export const groupName = g => named(g) ? g : '指定なし';
export const multiGroup = () => groups().length > 1;
/** 絞り込み中のグループ。グループが 1 つだけのときと、もうないグループを選んでいたときは絞らない。 */
export const groupOn = () => multiGroup() && state.groupFilter !== ANY_GROUP && groups().some(g => gkey(g) === state.groupFilter);
/** 名前のあるグループで動いている人格。リポジトリの既定と同じでもタグを出す。既定のプロファイルの人格には出さない。 */
export const inNamedGroup = p => named(p.group);
export const groupTitle = p => `グループ ${p.group} で動いています`;
export const groupTag = p => inNamedGroup(p) ? html`<span class="gtag" title="${groupTitle(p)}">${p.group}</span>` : '';
/** 要約（digest）ができるまで、吹き出しの内容にする点 3 つの明滅。人格のログとホーム（タイムラインと issue の列）で同じ（#740）。 */
/** サブエージェントの結果の要約の記録（apply.js）。 */
export { isReturned, RETURNED_TEXT } from './apply.js';
export const digestDots = () => html`<span class="dots" role="img" aria-label="要約を作っています"><i></i><i></i><i></i></span>`;
/* テンプレートでは、続けて読む文字と値を 1 つの文字列にまとめて渡す（`${`#${n}`}` のように）。
   固定の文字と値が別の文字のノードに分かれると、字詰めが変わって見た目がずれる。 */
export const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');
export const HAS_SCROLLEND = 'onscrollend' in window;
/**
 * 大きな画面の、画面の長い辺の下限（CSS の px）。src/site-page.ts の LARGE_SCREEN と同じ数にする（bun test で確かめる）。
 * 画面の長い辺（screen.width と screen.height の大きいほう）がこれ以上なら大きな画面とし、html に den-large を付けてコンソールを 0.875 倍で描く（panel.css）。
 */
export const LARGE_SCREEN = 1200;
/**
 * 大きな画面なら html に den-large を付ける。開いたときに 1 回だけ決め、ウィンドウの大きさを変えても、端末を回しても付け外ししない。
 * 最初に描く前に呼ぶ（panel.js が始めに呼ぶ。コンソールの JS より先に描くことがあるので、ページの head の script も先に付ける）。
 */
export const markLargeScreen = () => {
  if (Math.max(screen.width, screen.height) >= LARGE_SCREEN) document.documentElement.classList.add('den-large');
};
/** 大きな画面か（html の den-large）。 */
export const largeScreen = () => document.documentElement.classList.contains('den-large');
/*
 * コンソールを描く倍率（panel.css の --z。大きな画面（画面の長い辺が 1200px 以上、html の den-large）では 0.875、それより小さな画面では 1）。html の zoom で掛ける。
 * 画面の座標（clientX、getBoundingClientRect）は縮めたあとの大きさ、コンソールの CSS の px（style、offsetTop、clientWidth）は縮める前の大きさなので、
 * 画面の座標を CSS に書くときは cssZoom() で割り、CSS の大きさを画面の座標と比べるときは掛ける。
 */
export const cssZoom = () => document.documentElement.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
/** 幅が w px（縮める前の大きさ）以上の画面。大きな画面（den-large）では、縮めたあとの大きさで測る（w × --large-zoom 以上）。panel.css の @media と同じ分け方。 */
export const minWidthQuery = w => {
  if (!largeScreen()) return window.matchMedia(`(min-width: ${w}px)`);
  // 読めなければ、panel.css の @media に数で書いた値と同じ 0.875 にする
  const large = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--large-zoom')) || 0.875;
  return window.matchMedia(`(min-width: ${w * large}px)`);
};
export const rel = t => {
  // 最終活動がない（まだ何もしていない）。状態の言葉は使わない（増やした直後のオンラインの担当にも出る）
  if (t === null || t === undefined) return '活動なし';
  const d = Date.now() - t;
  if (d < MIN) return 'たった今';
  if (d < H) return Math.floor(d / MIN) + '分前';
  if (d < D) return Math.floor(d / H) + '時間前';
  return Math.floor(d / D) + '日前';
};
/** issue と PR の時刻。「前」を付けない。 */
export const ago = t => {
  const d = Date.now() - t;
  if (d < MIN) return '今';
  if (d < H) return Math.floor(d / MIN) + '分';
  if (d < D) return Math.floor(d / H) + '時間';
  return Math.floor(d / D) + '日';
};
/** ログの流れの段の時刻。1 時間以内は「n分前」、今日と昨日は「今日 9:12」、それより前は「11/3 9:12」（年が違えば年も）。 */
export const stamp = t => {
  if (Date.now() - t < H) return rel(t);
  const d = new Date(t);
  const clock = clockOf(t);
  const days = daysAgo(t);
  if (days === 0) return `今日 ${clock}`;
  if (days === 1) return `昨日 ${clock}`;
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}/${date} ${clock}`;
};

/** 記録のタグのうち、知っているものを決まった順に並べる。 */
export const knownTags = e => Array.isArray(e.tags) ? TAGS.filter(t => e.tags.includes(t)) : [];
export const feedHas = t => state.feedTags.includes(t);
/** talk のほかのタグを全部選んでいれば、記録を絞り込まない（タグのない記録も出す）。talk は吹き出しの出し入れだけに効く。 */
export const eventsAll = () => TAGS.every(t => t === 'talk' || feedHas(t));
/** talk を選んでいれば会話の吹き出しを出す。 */
export const talkShown = () => feedHas('talk');
/** リンク先にしてよい URL。http と https だけを通し、ほかは null。 */
export const httpUrl = u => typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null;
/** 記録のリンク先。http と https だけを通す。 */
export const eventUrl = e => httpUrl(e.url);
/** バージョンのコミット。読めなければ null。 */
export const commitOf = b => b && typeof b.commit === 'string' && b.commit ? b.commit : null;
/** PR のマージ先のバッジ（#734）。マージ先がデフォルトブランチ以外の PR（`non_default_base`）だけ「→ <ブランチ名>」。ほかは出さない。 */
export const baseTag = pr => pr && typeof pr.non_default_base === 'string' && pr.non_default_base
  ? html`<span class="wbase" title="${`マージ先 ${pr.non_default_base}`}">${`→ ${pr.non_default_base}`}</span>` : '';
