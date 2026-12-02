/**
 * 人格が WebFetch で開いたページと、WebSearch で検索した語を検出する。
 * WebFetch の `prompt` と、結果の内容は持たない。
 */

import { domainToUnicode } from "node:url";

/** 結果を待っている Web の閲覧。結果が届くまでトランスクリプトの読み取り位置と一緒に残す。 */
export type WebVisit = { tool: "fetch"; url: string } | { tool: "search"; query: string };

/** 記録の文に出す検索語の長さ（字数）の上限。超えたら切って「…」を付ける。 */
export const MAX_QUERY_LENGTH = 100;

/** 改行・タブなどの空白と制御文字。続いていれば 1 つの空白にまとめる。 */
const SPACES = /[\s\p{Cc}]+/gu;
/** 文の向きを変える字（U+202E など）と、幅のない空白（U+200B）。文の見た目を崩すので検索語から外す。 */
const INVISIBLE = /[؜​‎‏‪-‮⁦-⁩﻿]/gu;
/** 読める字に戻すと記録の文を崩す字。空白、制御文字、書式の字（`\p{Cf}`。U+202E や幅のない空白など）。 */
const UNSAFE = /[\s\p{Cc}\p{Cf}]/u;

/** ツールの呼び出しから、検出する Web の閲覧。検出しないもの（ほかのツール、`http`・`https` でない URL、空の検索語）は null。 */
export function webVisit(name: unknown, input: unknown): WebVisit | null {
  const fields = (typeof input === "object" && input !== null ? input : {}) as { url?: unknown; query?: unknown };
  if (name === "WebFetch") {
    if (typeof fields.url !== "string") return null;
    const url = withoutCredentials(fields.url.trim());
    return url === null || pageOf(url) === null ? null : { tool: "fetch", url };
  }
  if (name === "WebSearch") {
    if (typeof fields.query !== "string") return null;
    const query = searchText(fields.query);
    return query ? { tool: "search", query } : null;
  }
  return null;
}

/** Web の閲覧の記録の文・タグ・リンク先。 */
export function webEvent(visit: WebVisit): { text: string; tags: string[]; url: string | null } {
  if (visit.tool === "search") return { text: `「${searchText(visit.query)}」を検索`, tags: ["web"], url: null };
  const url = withoutCredentials(visit.url) ?? visit.url;
  return { text: `${pageOf(url) ?? url} を開いた`, tags: ["web"], url };
}

/**
 * 記録の文に出す検索語。改行・制御文字・続く空白を 1 つの空白にまとめ、文の向きを変える字と幅のない空白を外し、前後の空白を外す。
 * `MAX_QUERY_LENGTH` 字を超えたら切って「…」を付ける。字数はサロゲートペアを 1 字と数える。
 */
function searchText(raw: string): string {
  return clipChars(oneLine(raw), MAX_QUERY_LENGTH);
}

/** 改行・制御文字・続く空白を 1 つの空白にまとめ、文の向きを変える字と幅のない空白を外し、前後の空白を外す。 */
export function oneLine(raw: string): string {
  return raw.replace(INVISIBLE, "").replace(SPACES, " ").trim();
}

/** `max` 字を超えたら切って「…」を付ける。字数はサロゲートペアを 1 字と数える。 */
export function clipChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : text;
}

/**
 * URL から利用者名とパスワードを外す。personas.json とコンソールのリンクに残さないため。検索部分とフラグメントは残す。
 * 利用者名もパスワードもなければ、書かれたまま返す。読めない URL は null。
 */
export function withoutCredentials(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!url.username && !url.password) return raw;
  url.username = "";
  url.password = "";
  return url.href;
}

/**
 * 記録の文に出すページの名前。スキーム、利用者名とパスワード、検索部分（`?…`）、フラグメント（`#…`）を外した `example.com/path`。
 * ホストは読める字にする（`xn--…` の国際化ドメイン名を `日本語.jp` に）。パスだけのトップ（`/`）は外す。`http`・`https` でない、読めない URL は null。
 */
export function pageOf(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname === "/" ? "" : url.pathname;
  const port = url.port ? `:${url.port}` : "";
  return `${hostText(url.hostname)}${port}${decoded(path)}`;
}

/** ホストを読める字にする。戻せない、戻すと文を崩す字が入るならそのまま。 */
function hostText(hostname: string): string {
  const text = domainToUnicode(hostname);
  return !text || UNSAFE.test(text) ? hostname : text;
}

/** パスの `%E3%81%82` などを読める字に戻す。戻せない、戻すと空白・制御文字・書式の字が入るならそのまま。 */
function decoded(path: string): string {
  try {
    const text = decodeURI(path);
    return UNSAFE.test(text) ? path : text;
  } catch {
    return path;
  }
}
