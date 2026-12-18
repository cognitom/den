// コンソールの、den の中のページへのリンク（#662、#667）。ホームのタイムラインと issue の列、メンバーの列、詳細のタイムラインで同じ部品を使う。
// 文脈（ctx）を受けて関数を返す。アドレスの作り方（personaAddress、issueAddress）と移り方（goIssue、goMember）は、使うときに ctx から読む。
// - 文の中の「#621」「PR #622」「owner/repo#12」を茶色の字のリンクにし、押すとそのリポジトリのイシューで、その issue か PR を選ぶ（#1165）。
// - issue・PR の記録の ↗ も同じ行き先。ほかの記録の ↗ は今までどおりそのリンク。
// - ホームの issue の列のバー・カードのタイトル・PR の行も同じ行き先（#683）。issue のカードの PR の行は、PR ではなくその issue（#1197）。
// - 人格の名前を、メンバーのその人格の列へのリンクにする。den の外の相手はリンクにしない。
// - 記録の文のフィールド。パスの記録（を編集した・に書き込んだ）は、パスの頭の側を切る（#788）。
import { html, nothing } from 'lit-html';
import { byId, digestDots, eventUrl, isReturned, RETURNED_TEXT, state } from './common.js';
import { EXT_SVG } from './icons.js';
import { refParts, urlRef } from './timeline.js';

/** パスの記録の文（src/uses.ts の Edit・NotebookEdit・Write）。1 つ目がパス、2 つ目が空白から後（動詞と「（失敗）」）。 */
const PATH_EVENT = /^(.+?)( (?:を編集した|に書き込んだ)(?:（失敗）)?)$/s;
/** パスの記録を出すツール。ほかのツールの文がたまたま「を編集した」で終わっても、パスとして切らない。 */
const PATH_TOOLS = new Set(['Edit', 'NotebookEdit', 'Write']);

export function createLinks(ctx) {
  /**
   * 人格の名前（内容 inner）を、メンバーのその人格の列へのリンク（class は cls と tlp）にする。
   * den の外の相手はリンクにせず、cls があれば同じ class の span、なければ内容のまま。title は詰めた名前の全体。
   */
  function personaLink(id, inner, cls = '', title = null) {
    const t = title ?? nothing;
    if (id && byId(id)) return html`<a class="${cls ? `${cls} tlp` : 'tlp'}" href="${ctx.personaAddress(id)}" title=${t} data-go-persona="${id}">${inner}</a>`;
    return cls ? html`<span class="${cls}" title=${t}>${inner}</span>` : inner;
  }

  /** リポジトリ（`owner/repo`）の den の人格。repos.json になければ空。 */
  const personasOf = repo => {
    const key = repo.toLowerCase();
    return state.personas.filter(p => typeof p.repo_full === 'string' && p.repo_full.toLowerCase() === key);
  };
  /**
   * 番号（`{ repo, number, pr }`。repo が null なら persona のリポジトリ）の行き先 { href, id（den の中なら人格 id、GitHub なら null）, n }。
   * den のリポジトリなら、そのリポジトリのイシュー（どの一覧にもない PR も、そこで出せる。view-issue.js）。repos.json にないリポジトリは GitHub。リポジトリが分からなければ null。
   */
  function refTarget(ref, persona) {
    const home = byId(persona);
    const repo = ref.repo ?? (home && home.repo_full ? home.repo_full : null);
    if (!repo) return null;
    const n = ref.number;
    const mine = personasOf(repo)[0];
    if (!mine) return { href: `https://github.com/${repo}/${ref.pr ? 'pull' : 'issues'}/${n}`, id: null, n };
    return { href: ctx.issueAddress(mine.id, n), id: mine.id, n };
  }

  /** 文の中の分けた字の覚え（描き直すたびに分けない）。 */
  const partsMemo = new Map();
  function partsOf(text) {
    let got = partsMemo.get(text);
    if (got) return got;
    if (partsMemo.size > 2000) partsMemo.clear();
    got = refParts(text);
    partsMemo.set(text, got);
    return got;
  }
  /** 文の中の「#621」「PR #622」「owner/repo#12」を茶色の字のリンクにする。番号だけのものは persona のリポジトリ。行き先が分からない番号は字のまま。 */
  function linked(text, persona) {
    if (typeof text !== 'string' || !text) return text ?? '';
    const parts = partsOf(text);
    if (parts.length === 1 && typeof parts[0] === 'string') return parts[0];
    return parts.map(p => {
      if (typeof p === 'string') return p;
      const t = refTarget(p, persona);
      if (!t) return p.text;
      return t.id
        ? html`<a class="tlref" href="${t.href}" data-go-owner="${t.id}" data-go-issue="${String(t.n)}">${p.text}</a>`
        : html`<a class="tlref" href="${t.href}" target="_blank" rel="noopener">${p.text}</a>`;
    });
  }

  /**
   * 記録の文のフィールド（.evt）。`<パス> を編集した`・`<パス> に書き込んだ`（後ろに「（失敗）」も）の記録（tool が Edit・NotebookEdit・Write のもの）は、
   * パス（.evp）を頭の側から「…」で切り、動詞（.evv）は切らない（#788）。切る位置は幅で決まる（direction: rtl。内容は bdi で左から右に並べる）。
   * ほかは文（番号はリンク）を末尾から切る。
   */
  function eventText(e, persona) {
    // サブエージェントの結果は「サブエージェントが返した: <要約>」を 1 行で（あふれたら末尾を「…」）。要約を作っている間は点を明滅させる
    if (isReturned(e)) {
      return html`<span class="evt">${RETURNED_TEXT}: ${typeof e.summary === 'string' ? linked(e.summary, persona) : digestDots()}</span>`;
    }
    const m =e.kind === 'tool' && PATH_TOOLS.has(e.tool) && typeof e.text === 'string' ? PATH_EVENT.exec(e.text) : null;
    if (!m) return html`<span class="evt">${linked(e.text, persona)}</span>`;
    return html`<span class="evt evpath"><span class="evp"><bdi dir="ltr">${m[1]}</bdi></span><span class="evv">${m[2]}</span></span>`;
  }

  /**
   * 内容 inner を、番号 ref（`{ repo, number, pr }`）の行き先へのリンク（class は cls）にする（#683。ホームの issue の列のバー・タイトル・PR の行）。
   * 行き先は文の中の番号と同じ。den の中なら押すとその場で移り、GitHub なら新しいタブ。行き先が分からなければ同じ class（tlp は除く）の span。
   */
  function refLink(ref, inner, cls) {
    const t = refTarget(ref, null);
    if (t && t.id) return html`<a class="${cls}" href="${t.href}" data-go-owner="${t.id}" data-go-issue="${String(t.n)}">${inner}</a>`;
    if (t) return html`<a class="${cls}" href="${t.href}" target="_blank" rel="noopener">${inner}</a>`;
    // リンクにしないときは、押したときの地（.tlp）を付けない
    return html`<span class="${cls.split(' ').filter(c => c !== 'tlp').join(' ')}">${inner}</span>`;
  }

  /**
   * 記録 e の右端の ↗（class は cls）。issue・PR の記録は、den のリポジトリなら文の中の番号と同じ den の中のページを開く。
   * ほか（push など、repos.json にないリポジトリ）は今までどおりそのリンクを新しいタブで開く。リンク先がなければ空。
   */
  function extLink(e, persona, cls = 'ext') {
    const url = eventUrl(e);
    if (!url) return '';
    const ref = urlRef(url);
    const t = ref ? refTarget(ref, persona) : null;
    if (t && t.id) return html`<a class="${cls}" href="${t.href}" data-go-owner="${t.id}" data-go-issue="${String(t.n)}" aria-label="${`${ref.pr ? 'PR ' : ''}#${t.n} を開く`}">${EXT_SVG}</a>`;
    return html`<a class="${cls}" href="${url}" target="_blank" rel="noopener" aria-label="リンクを開く">${EXT_SVG}</a>`;
  }

  /**
   * click。den の中のページへのリンク（番号と ↗、人格の名前、ホームの「古い回はイシューの詳細で」）を受けたら true。
   * リンクを新しいタブで開く操作（修飾キー）と、インターフェースがないときはブラウザに任せる。行の押下（詳細を開く）より先に受ける。
   */
  function linkClick(e) {
    const issue = e.target.closest('[data-go-issue]');
    const persona = !issue && e.target.closest('[data-go-persona]');
    const el = issue || persona;
    if (!el) return false;
    if (el.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !ctx.port)) return true;
    e.preventDefault();
    if (issue) ctx.goIssue(issue.dataset.goOwner, Number(issue.dataset.goIssue));
    else ctx.goMember(persona.dataset.goPersona);
    return true;
  }

  return { personaLink, linked, eventText, refLink, extLink, linkClick };
}
